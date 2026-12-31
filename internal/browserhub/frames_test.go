package browserhub

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// framePage answers like App Store Connect: the page itself has no sign-in boxes, its
// cross-origin frame (idmsa.apple.com) has them. box is where the top document says the frame's
// viewport sits; clicks and typing land in clicks / typed.
type framePage struct {
	mu       sync.Mutex
	top      string
	frameURL string
	fields   credFields // in the frame
	box      frameBox
	topText  string
	clicks   [][2]float64
	typed    map[string]string
	scripted map[string]string
	focus    string
	matches  bool
	// unfocused: the click did not leave the focus in the box.
	unfocused bool
}

func (p *framePage) answer(op, agentOp string, args map[string]any) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	if op == "evalFrame" {
		body, _ := args["body"].(string)
		m := evalCall.FindStringSubmatch(body)
		if m == nil || args["frame"] != "f1" {
			return `{"ok":false,"error":"no frame"}`
		}
		var a map[string]any
		_ = json.Unmarshal([]byte(m[2]), &a)
		switch m[1] {
		case "credFields":
			return ok(p.fields)
		case "where":
			return ok(frameWhere{Href: p.frameURL, VW: 400, VH: 300})
		case "resolve":
			p.focus, _ = a["ref"].(string)
			return ok(resolved{X: 10, Y: 20, Hit: true})
		case "clicked":
			return ok(map[string]any{"down": true})
		case "matches":
			return ok(map[string]any{"match": p.matches})
		case "fill":
			ref, _ := a["ref"].(string)
			p.scripted[ref], _ = a["value"].(string)
			return ok(map[string]any{"ok": true})
		case "prepareType":
			return ok(map[string]any{"ok": !p.unfocused})
		}
		return ok(map[string]any{"ok": true})
	}
	switch {
	case op == "state":
		return ok(browserState{URL: p.top, Title: "App Store Connect", Visible: true})
	case op == "frames":
		return ok([]frameRef{{ID: "f1", URL: p.frameURL}})
	case agentOp == "credFields":
		return ok(credFields{})
	case agentOp == "frameBox":
		return ok(p.box)
	case op == "click":
		x, _ := args["x"].(float64)
		y, _ := args["y"].(float64)
		p.clicks = append(p.clicks, [2]float64{x, y})
		return ok(map[string]any{"method": "native"})
	case op == "type":
		p.typed[p.focus], _ = args["text"].(string)
		return ok(map[string]any{"method": "native"})
	case agentOp == "observe":
		return ok(map[string]any{"url": p.top, "title": "App Store Connect", "text": p.topText})
	}
	return ok(map[string]any{"ok": true})
}

func frameTestHub(t *testing.T, p *framePage) (*agentHub, *fakeNative) {
	t.Helper()
	stubSiteKeychain(t)
	p.typed, p.scripted = map[string]string{}, map[string]string{}
	h, f := newTestHub(nil)
	f.answer = p.answer
	h.creds = &credentialStore{path: filepath.Join(t.TempDir(), "browser-credentials.json")}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	return h, f
}

func appleLogin() *framePage {
	return &framePage{
		top:      "https://appstoreconnect.apple.com/login",
		frameURL: "https://idmsa.apple.com/appleauth/auth/signin?frame_id=x",
		fields:   credFields{User: "e1", Pass: "e2"},
		box:      frameBox{Found: true, X: 100, Y: 50, Scale: 1},
		topText:  "url: https://appstoreconnect.apple.com/login\n\n" + crossFrameMark + "，文字读不到) https://idmsa.apple.com/appleauth/auth/signin\n",
		matches:  true,
	}
}

func TestPasswordCardReachesTheSignInFormInACrossOriginFrame(t *testing.T) {
	p := appleLogin()
	h, _ := frameTestHub(t, p)
	ctx := context.Background()

	page, err := h.credential(ctx, "s1", "page", credentialArgs{})
	if err != nil {
		t.Fatal(err)
	}
	pg := page.(map[string]any)
	// The card names the frame's site: the password goes there and nowhere else.
	if pg["host"] != "idmsa.apple.com" || pg["password"] != true || pg["user"] != true {
		t.Fatalf("page = %v", pg)
	}
	// A card answered for the page's own site does not fill the frame.
	if _, err := h.credential(ctx, "s1", "fill", credentialArgs{Kind: "password", Username: "a@b.com", Password: "pw1", Host: "appstoreconnect.apple.com"}); err == nil {
		t.Fatal("filled a card made for another site")
	}
	if _, err := h.credential(ctx, "s1", "fill", credentialArgs{Kind: "password", Username: "a@b.com", Password: "pw1", Host: "idmsa.apple.com", Save: true}); err != nil {
		t.Fatal(err)
	}
	if p.typed["e1"] != "a@b.com" || p.typed["e2"] != "pw1" {
		t.Fatalf("typed = %v", p.typed)
	}
	// The virtual mouse clicks the box inside the frame: frame offset plus the point in the frame.
	if len(p.clicks) != 2 || p.clicks[0] != [2]float64{110, 70} {
		t.Fatalf("clicks = %v", p.clicks)
	}
	if items := h.creds.list(); len(items) != 1 || items[0].Host != "idmsa.apple.com" {
		t.Fatalf("saved = %v", items)
	}
	// Next time login fills it from the keychain, into the frame.
	p.typed = map[string]string{}
	if _, err := h.call(ctx, "s1", "login", agentArgs{}); err != nil {
		t.Fatal(err)
	}
	if p.typed["e2"] != "pw1" {
		t.Fatalf("login typed %v", p.typed)
	}
}

func TestFrameFillFallsBackToTheScriptWhenTheFrameCannotBePlaced(t *testing.T) {
	p := appleLogin()
	p.box = frameBox{Found: false}
	h, _ := frameTestHub(t, p)
	if _, err := h.credential(context.Background(), "s1", "fill", credentialArgs{Kind: "password", Username: "a@b.com", Password: "pw1", Host: "idmsa.apple.com"}); err != nil {
		t.Fatal(err)
	}
	if len(p.clicks) != 0 || p.scripted["e1"] != "a@b.com" || p.scripted["e2"] != "pw1" {
		t.Fatalf("clicks %v scripted %v", p.clicks, p.scripted)
	}
}

func TestObserveSeesThePasswordBoxInACrossOriginFrame(t *testing.T) {
	p := appleLogin()
	h, f := frameTestHub(t, p)
	obs, err := h.call(context.Background(), "s1", "observe", agentArgs{})
	if err != nil {
		t.Fatal(err)
	}
	m := obs.(map[string]any)
	if m["password"] != true {
		t.Fatalf("password not seen in the frame: %v", m)
	}
	if text, _ := m["text"].(string); !strings.Contains(text, "idmsa.apple.com 页面里") {
		t.Fatalf("no line about the frame's form: %q", text)
	}
	// A page that shows no frame it cannot read is not searched.
	p.topText = "url: https://appstoreconnect.apple.com/\n\nlink \"首页\" [@e1]\n"
	before := len(f.seen())
	if _, err := h.call(context.Background(), "s1", "observe", agentArgs{}); err != nil {
		t.Fatal(err)
	}
	for _, op := range f.seen()[before:] {
		if op == "frames" || op == "evalFrame" {
			t.Fatalf("searched the frames without a cross-origin frame on the page: %v", f.seen()[before:])
		}
	}
}

func TestCodeSplitIntoBoxesIsTypedFromTheFirstBox(t *testing.T) {
	h, f := newTestHub(nil)
	stubSiteKeychain(t)
	h.creds = &credentialStore{path: filepath.Join(t.TempDir(), "browser-credentials.json")}
	var mu sync.Mutex
	typed := ""
	land := true
	var boxesFilled string
	f.answer = func(op, agentOp string, args map[string]any) string {
		mu.Lock()
		defer mu.Unlock()
		switch {
		case op == "state":
			return ok(browserState{URL: "https://id1.cloud.huawei.com/CAS/portal/loginAuth.html", Visible: true})
		case agentOp == "credFields":
			return ok(credFields{User: "e2", Pass: "e3", Code: "e13", Boxes: 6})
		case agentOp == "resolve":
			return ok(resolved{X: 10, Y: 20, Hit: true})
		case agentOp == "clicked":
			return ok(map[string]any{"down": true})
		case op == "type":
			typed, _ = args["text"].(string)
			return ok(map[string]any{})
		case agentOp == "boxesValue":
			if land {
				return ok(map[string]any{"value": typed})
			}
			return ok(map[string]any{"value": typed[:1]})
		case agentOp == "fillBoxes":
			boxesFilled, _ = args["value"].(string)
			return ok(map[string]any{"ok": true})
		case agentOp == "fill":
			return ok(map[string]any{"ok": false})
		}
		return ok(map[string]any{"ok": true})
	}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	ctx := context.Background()
	if _, err := h.credential(ctx, "s1", "fill", credentialArgs{Kind: "code", Code: "599006", Host: "id1.cloud.huawei.com"}); err != nil {
		t.Fatal(err)
	}
	if typed != "599006" || boxesFilled != "" {
		t.Fatalf("typed %q, box script %q", typed, boxesFilled)
	}
	// The page did not move along by itself: one character into each box by script.
	land = false
	if _, err := h.credential(ctx, "s1", "fill", credentialArgs{Kind: "code", Code: "123456", Host: "id1.cloud.huawei.com"}); err != nil {
		t.Fatal(err)
	}
	if boxesFilled != "123456" {
		t.Fatalf("box script got %q", boxesFilled)
	}
}

// A page of another site that frames a sign-in form gets nothing: neither a card for the framed
// site nor that site's saved password (the page around the frame can take the focus back).
func TestAFrameOfAnotherSiteIsNotFilled(t *testing.T) {
	p := appleLogin()
	p.top = "https://evil.example/"
	h, _ := frameTestHub(t, p)
	ctx := context.Background()
	if _, err := h.creds.save("idmsa.apple.com", "a@b.com", "pw1"); err != nil {
		t.Fatal(err)
	}
	page, err := h.credential(ctx, "s1", "page", credentialArgs{})
	if err != nil {
		t.Fatal(err)
	}
	if pg := page.(map[string]any); pg["host"] != "evil.example" || pg["password"] != false {
		t.Fatalf("page = %v", pg)
	}
	if _, err := h.call(ctx, "s1", "login", agentArgs{}); err == nil {
		t.Fatal("login filled another site's frame")
	}
	if len(p.typed) != 0 || len(p.scripted) != 0 {
		t.Fatalf("typed %v scripted %v", p.typed, p.scripted)
	}
}

// When the click did not leave the focus in the box, nothing is typed by keyboard: keys would go
// to whatever has the focus. The script writes into the box instead.
func TestNoTypingWhenTheBoxDidNotGetTheFocus(t *testing.T) {
	p := appleLogin()
	p.unfocused = true
	h, _ := frameTestHub(t, p)
	if _, err := h.credential(context.Background(), "s1", "fill", credentialArgs{Kind: "password", Username: "a@b.com", Password: "pw1", Host: "idmsa.apple.com"}); err != nil {
		t.Fatal(err)
	}
	if len(p.typed) != 0 || p.scripted["e2"] != "pw1" {
		t.Fatalf("typed %v scripted %v", p.typed, p.scripted)
	}
}

func TestIPAddressesAreSitesOfTheirOwn(t *testing.T) {
	if sameSite("192.168.1.1", "203.0.1.1") || sameSite("10.0.1.1", "192.168.1.1") {
		t.Fatal("two addresses taken for one site")
	}
	if !sameSite("192.168.1.1", "192.168.1.1") || !sameSite("id.apple.com", "idmsa.apple.com") {
		t.Fatal("same site not taken")
	}
	// A public address framing the router's sign-in page gets nothing.
	p := appleLogin()
	p.top, p.frameURL = "http://203.0.1.1/", "http://192.168.1.1/login.html"
	h, _ := frameTestHub(t, p)
	page, err := h.credential(context.Background(), "s1", "page", credentialArgs{})
	if err != nil {
		t.Fatal(err)
	}
	if pg := page.(map[string]any); pg["host"] != "203.0.1.1" || pg["password"] != false {
		t.Fatalf("page = %v", pg)
	}
}

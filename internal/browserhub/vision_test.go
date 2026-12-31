package browserhub

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestParseVisionBoxes(t *testing.T) {
	answer := "好的：\n```json\n[{\"text\":\"登录\",\"box\":[100,50,200,100]},{\"text\":\" \",\"box\":[0,0,10,10]},{\"text\":\"反了\",\"box\":[600,900,500,800]},{\"text\":\"坏\",\"box\":[1,2]}]\n```"
	boxes, err := parseVisionBoxes(answer, 800, 600)
	if err != nil || len(boxes) != 2 {
		t.Fatalf("boxes %+v %v", boxes, err)
	}
	if b := boxes[0]; b.Text != "登录" || b.X != 80 || b.Y != 30 || b.W != 80 || b.H != 30 {
		t.Fatalf("first %+v", b)
	}
	if b := boxes[1]; b.X != 400 || b.Y != 480 || b.W != 80 {
		t.Fatalf("swapped corners %+v", b)
	}
	if _, err := parseVisionBoxes("看不清", 800, 600); err == nil {
		t.Fatal("no list accepted")
	}
}

func TestVisionClientRead(t *testing.T) {
	var got map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer tok" {
			http.Error(w, "bad", http.StatusBadRequest)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]any{"content": `[{"text":"发布","box":[0,0,500,100]}]`}}}})
	}))
	defer srv.Close()
	c := visionClient{base: srv.URL + "/", token: "tok", http: srv.Client()}
	boxes, err := c.read(context.Background(), "cheap-vision", "QUJD", 1000, 500)
	if err != nil || len(boxes) != 1 || boxes[0].Text != "发布" || boxes[0].W != 500 || boxes[0].H != 50 {
		t.Fatalf("boxes %+v %v", boxes, err)
	}
	b, _ := json.Marshal(got)
	if got["model"] != "cheap-vision" || !strings.Contains(string(b), "data:image/jpeg;base64,QUJD") {
		t.Fatalf("request %s", b)
	}
}

// Windows without the Chinese OCR language: the hub reads the screen with a
// vision model, once per unchanged screen, and falls back to the recognizer
// in the language it has when there is no model.
func TestHubOCRFallsBackToVision(t *testing.T) {
	h, f := newTestHub(func(op, _ string, args map[string]any) string {
		switch op {
		case "ocr":
			if args["any"] == true {
				return `{"ok":true,"value":[{"text":"Sign in","x":1,"y":2,"w":3,"h":4,"confidence":0.9}]}`
			}
			return `{"ok":false,"error":"` + winOCRNoChinese + `"}`
		case "snapshot":
			return `{"ok":true,"value":{"data":"QUJD","width":2000,"height":1000,"viewWidth":1000}}`
		}
		return `{"ok":true,"value":{}}`
	})
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]any{"content": `[{"text":"发布笔记","box":[100,100,300,200]}]`}}}})
	}))
	defer srv.Close()
	old := visionReader
	defer func() { visionReader = old }()
	visionReader = func() (visionClient, string, error) {
		return visionClient{base: srv.URL, token: "t", http: srv.Client()}, "v", nil
	}
	for i := 0; i < 2; i++ {
		boxes, err := h.ocr(context.Background(), "tab")
		if err != nil || len(boxes) != 1 || boxes[0].Text != "发布笔记" || boxes[0].X != 100 || boxes[0].H != 50 {
			t.Fatalf("vision boxes %+v %v", boxes, err)
		}
	}
	if calls != 1 {
		t.Fatalf("model called %d times for one screen", calls)
	}
	visionReader = func() (visionClient, string, error) { return visionClient{}, "", errNoVisionModel }
	h.visionSeen = nil
	boxes, err := h.ocr(context.Background(), "tab")
	if err != nil || len(boxes) != 1 || boxes[0].Text != "Sign in" {
		t.Fatalf("fallback boxes %+v %v", boxes, err)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if strings.Join(f.ops, ",") != "ocr,snapshot,ocr,snapshot,ocr,ocr" {
		t.Fatalf("ops %v", f.ops)
	}
}

// A certificate error: the agent hears what failed and when it may go on;
// with allowCertError the page is opened past it (certallow) and read.
func TestAgentOpenPastACertificateError(t *testing.T) {
	var f *fakeNative
	allowed := func() bool {
		f.mu.Lock()
		defer f.mu.Unlock()
		for _, c := range f.commands {
			if c.Op == browserOpCertAllow {
				return true
			}
		}
		return false
	}
	answer := func(op, agentOp string, args map[string]any) string {
		if op == "state" {
			s := browserState{URL: "https://old.example/", Title: "T", Visible: true}
			if !allowed() {
				s.LoadError = &browserLoadError{Code: -1202, Description: "证书无效", Cert: true, URL: "https://intra.example/"}
			}
			return ok(s)
		}
		return page("https://intra.example/")(op, agentOp, args)
	}
	h, fake := newTestHub(answer)
	f = fake
	f.bind = func(req int64, session, _ string) { h.pageBind(fakeWin{}, req, session, "tab-9", false) }
	got, err := h.call(context.Background(), "s1", "open", agentArgs{URL: "https://intra.example/"})
	if err != nil {
		t.Fatal(err)
	}
	text, _ := got.(map[string]any)["text"].(string)
	if !strings.Contains(text, "证书无效") || !strings.Contains(text, "allowCertError") || allowed() {
		t.Fatalf("first open: %q (allowed %v)", text, allowed())
	}
	if _, err := h.call(context.Background(), "s1", "open", agentArgs{URL: "https://intra.example/", AllowCertError: true}); err != nil {
		t.Fatal(err)
	}
	f.mu.Lock()
	var cert *browserRequest
	for i := range f.commands {
		if f.commands[i].Op == browserOpCertAllow {
			cert = &f.commands[i]
		}
	}
	f.mu.Unlock()
	if cert == nil || cert.ID != "tab-9" || cert.URL != "https://intra.example/" {
		t.Fatalf("certallow %+v", cert)
	}
	r := loadErrorResult(browserLoadError{Description: "证书已过期", Cert: true}, true)
	if !strings.Contains(r["text"].(string), "别再试") {
		t.Fatalf("retry text %v", r)
	}
}

// Long or machine text goes in as one block: the page's paste first, else
// one native insert; short plain text is still typed key by key.
func TestAgentTypePastesLongAndMachineText(t *testing.T) {
	pasteTaken := true
	h, f := newTestHub(func(op, agentOp string, args map[string]any) string {
		if op == "eval" && agentOp == "paste" {
			return ok(map[string]any{"ok": pasteTaken})
		}
		return page("https://a.com/")(op, agentOp, args)
	})
	f.bind = func(req int64, session, _ string) { h.pageBind(fakeWin{}, req, session, "tab-9", false) }
	if _, err := h.call(context.Background(), "s1", "open", agentArgs{URL: "https://a.com/"}); err != nil {
		t.Fatal(err)
	}
	ops := func() []string {
		f.mu.Lock()
		defer f.mu.Unlock()
		out := append([]string(nil), f.ops...)
		f.ops = nil
		return out
	}
	ops()
	key := "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC\n-----END PRIVATE KEY-----"
	got, err := h.call(context.Background(), "s1", "type", agentArgs{Value: key})
	if err != nil || got.(map[string]any)["method"] != "paste" {
		t.Fatalf("paste: %v %v", got, err)
	}
	if o := strings.Join(ops(), ","); strings.Contains(o, "type") || !strings.Contains(o, "eval:paste") {
		t.Fatalf("ops %s", o)
	}
	pasteTaken = false
	got, err = h.call(context.Background(), "s1", "type", agentArgs{Value: `{"a":1}`})
	if err != nil || got.(map[string]any)["method"] != "insert" {
		t.Fatalf("insert: %v %v", got, err)
	}
	if o := strings.Join(ops(), ","); !strings.Contains(o, "eval:paste") || !strings.Contains(o, ",type") {
		t.Fatalf("ops %s", o)
	}
	if _, err := h.call(context.Background(), "s1", "type", agentArgs{Value: "你好 world"}); err != nil {
		t.Fatal(err)
	}
	if o := strings.Join(ops(), ","); strings.Contains(o, "paste") {
		t.Fatalf("short text pasted: %s", o)
	}
	for text, want := range map[string]bool{"hello": false, "a\nb": true, "x[0]": true, strings.Repeat("字", 41): true, strings.Repeat("字", 40): false} {
		if pasteLike(text) != want {
			t.Errorf("pasteLike(%q) = %v", text, !want)
		}
	}
}

// An action refused while the user had the tab: handing it back tells the
// page which session waited, once; a hand-back nobody waited for says nothing.
func TestHandBackTellsTheWaitingSession(t *testing.T) {
	taken := false
	h, f := newTestHub(func(op, agentOp string, args map[string]any) string {
		if op == "state" {
			return ok(browserState{URL: "https://a.com/", Title: "T", Visible: true, TakenOver: taken})
		}
		return page("https://a.com/")(op, agentOp, args)
	})
	f.bind = func(req int64, session, _ string) { h.pageBind(fakeWin{}, req, session, "tab-9", false) }
	if _, err := h.call(context.Background(), "s1", "open", agentArgs{URL: "https://a.com/"}); err != nil {
		t.Fatal(err)
	}
	resumes := func() []string {
		f.mu.Lock()
		defer f.mu.Unlock()
		var out []string
		for _, js := range f.hostJS {
			if strings.Contains(js, "__qiaoBrowserResume") {
				out = append(out, js)
			}
		}
		return out
	}
	h.handedBack(fakeWin{}, "tab-9")
	if len(resumes()) != 0 {
		t.Fatal("told the page about a hand-back nobody waited for")
	}
	taken = true
	if _, err := h.call(context.Background(), "s1", "click", agentArgs{Ref: "e1"}); err != errTakenOver {
		t.Fatalf("click while taken over: %v", err)
	}
	taken = false
	h.handedBack(fakeWin{}, "tab-9")
	h.handedBack(fakeWin{}, "tab-9")
	got := resumes()
	if len(got) != 1 || !strings.Contains(got[0], `"session":"s1"`) {
		t.Fatalf("resume calls %v", got)
	}
}

// winOCRNoChinese is the Windows shell's ocr error without a Chinese OCR
// language (internal/app browser_winlogic.go), which the hub looks for.
const winOCRNoChinese = "ocr-no-chinese：这台 Windows 没有中文文字识别（OCR）语言包"

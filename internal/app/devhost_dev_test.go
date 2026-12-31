//go:build !production

package app

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

type fakeDevWindow struct {
	w, h int
}

func (f *fakeDevWindow) Size() (int, int) { return f.w, f.h }

func (f *fakeDevWindow) SetSize(width, height int) application.Window {
	f.w, f.h = width, height
	return nil
}

func devHostCall(t *testing.T, h http.Handler, token, path, body string) (int, string) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec.Code, rec.Body.String()
}

func TestDevHostResizeAndRestore(t *testing.T) {
	devHostMu.Lock()
	devHostSize = [2]int{}
	devHostMu.Unlock()
	win := &fakeDevWindow{w: 1280, h: 800}
	var shot string
	h := devHostHandler("secret", "/tmp/qiao-debug-log/desktop", func() (devWindow, func(string) error) {
		return win, func(file string) error { shot = file; return nil }
	})
	if code, _ := devHostCall(t, h, "", "/size", `{"width":760}`); code != http.StatusUnauthorized {
		t.Fatalf("no token: code %d, want 401", code)
	}
	if code, _ := devHostCall(t, h, "wrong", "/size", `{"width":760}`); code != http.StatusUnauthorized {
		t.Fatalf("wrong token: code %d, want 401", code)
	}
	if devFrameHeld() {
		t.Fatal("held before any debug resize")
	}
	if code, body := devHostCall(t, h, "secret", "/size", `{"width":760}`); code != http.StatusOK || win.w != 760 || win.h != 800 {
		t.Fatalf("resize: %d %s, window %dx%d", code, body, win.w, win.h)
	}
	if !devFrameHeld() {
		t.Fatal("a debug width must not be saved as the window frame")
	}
	// A second change keeps the size from before the first one for restore.
	devHostCall(t, h, "secret", "/size", `{"width":1024}`)
	if code, body := devHostCall(t, h, "secret", "/size", `{"restore":true}`); code != http.StatusOK || win.w != 1280 || win.h != 800 {
		t.Fatalf("restore: %d %s, window %dx%d", code, body, win.w, win.h)
	}
	if devFrameHeld() {
		t.Fatal("still held after restore")
	}
	// Nothing to restore (every page load asks): the window stays as it is.
	win.w = 900
	devHostCall(t, h, "secret", "/size", `{"restore":true}`)
	if win.w != 900 {
		t.Fatalf("restore without a change moved the window to %d", win.w)
	}
	if code, _ := devHostCall(t, h, "secret", "/size", `{"width":10}`); code != http.StatusBadRequest {
		t.Fatalf("tiny width: code %d, want 400", code)
	}
	if code, _ := devHostCall(t, h, "secret", "/shot", `{"file":"relative.jpg"}`); code != http.StatusBadRequest {
		t.Fatalf("relative shot path: code %d, want 400", code)
	}
	if code, _ := devHostCall(t, h, "secret", "/shot", `{"file":"/tmp/x.png"}`); code != http.StatusBadRequest {
		t.Fatalf("non-jpg shot path: code %d, want 400", code)
	}
	for _, outside := range []string{"/tmp/mark-1.jpg", "/tmp/qiao-debug-log/desktop/../x.jpg", "/tmp/qiao-debug-log/desktop.jpg"} {
		if code, _ := devHostCall(t, h, "secret", "/shot", `{"file":"`+outside+`"}`); code != http.StatusBadRequest {
			t.Fatalf("shot outside the log dir %s: code %d, want 400", outside, code)
		}
	}
	if code, body := devHostCall(t, h, "secret", "/shot", `{"file":"/tmp/qiao-debug-log/desktop/s1/mark-1.jpg"}`); code != http.StatusOK || shot != "/tmp/qiao-debug-log/desktop/s1/mark-1.jpg" {
		t.Fatalf("shot: %d %s, shot %q", code, body, shot)
	}
}

func TestDevHostWithoutWindow(t *testing.T) {
	h := devHostHandler("secret", "/tmp/x", func() (devWindow, func(string) error) { return nil, nil })
	if code, _ := devHostCall(t, h, "secret", "/size", `{"width":760}`); code != http.StatusConflict {
		t.Fatalf("no window: code %d, want 409", code)
	}
}

func TestDevHostEnvNamesTheEndpoint(t *testing.T) {
	env := devHostEnv()
	var host, token, logs bool
	for _, e := range env {
		logs = logs || e == "QIAO_DEBUG_LOG_DIR="+devLogDir()
		host = host || strings.HasPrefix(e, "QIAO_DEV_HOST=http://127.0.0.1:")
		token = token || (strings.HasPrefix(e, "QIAO_DEV_HOST_TOKEN=") && len(e) > len("QIAO_DEV_HOST_TOKEN="))
	}
	if !host || !token || !logs {
		t.Fatalf("devHostEnv() = %v", env)
	}
}

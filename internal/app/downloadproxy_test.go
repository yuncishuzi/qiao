package app

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func withSystemProxy(t *testing.T, p systemProxy) {
	t.Helper()
	old := readSystemProxy
	reset := func() { systemProxyMu.Lock(); systemProxyAt = time.Time{}; systemProxyMu.Unlock() }
	t.Cleanup(func() { readSystemProxy = old; reset() })
	readSystemProxy = func() systemProxy { return p }
	reset()
}

func TestParseSystemProxy(t *testing.T) {
	p := parseScutilProxy("<dictionary> {\n  ExceptionsList : <array> {\n    0 : localhost\n    1 : 192.168.0.0/16\n    2 : *.local\n  }\n  HTTPEnable : 1\n  HTTPPort : 8888\n  HTTPProxy : 127.0.0.1\n  HTTPSEnable : 1\n  HTTPSPort : 7890\n  HTTPSProxy : 127.0.0.1\n}\n")
	if p.server != "127.0.0.1:7890" || len(p.bypass) != 3 {
		t.Fatalf("scutil: %+v", p)
	}
	if off := parseScutilProxy("<dictionary> {\n  HTTPSEnable : 0\n  HTTPSPort : 7890\n  HTTPSProxy : 127.0.0.1\n}\n"); off.server != "" {
		t.Fatalf("switched off: %+v", off)
	}
	for in, want := range map[string]string{
		"127.0.0.1:7890": "127.0.0.1:7890",
		"http=127.0.0.1:1;https=127.0.0.1:2;socks=x:3": "127.0.0.1:2",
		"http://127.0.0.1:7890/":                       "127.0.0.1:7890",
		"":                                             "",
	} {
		if got := parseWindowsProxy(in, "<local>").server; got != want {
			t.Errorf("windows %q = %q, want %q", in, got, want)
		}
	}
}

func TestBypassed(t *testing.T) {
	list := []string{"localhost", "192.168.0.0/16", "*.corp.test", "10.*", "<local>"}
	for host, want := range map[string]bool{"github.com": false, "192.168.3.4": true, "a.corp.test": true, "10.1.1.1": true, "nas": true, "corp.test.com": false} {
		if got := bypassed(host, list); got != want {
			t.Errorf("%s = %v", host, got)
		}
	}
}

// The plugins' downloads go through the shell, and so through the system proxy.
func TestComponentRelayUsesTheSystemProxy(t *testing.T) {
	for _, k := range []string{"HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy"} {
		t.Setenv(k, "")
	}
	var asked string
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = r.URL.String()
		_, _ = io.WriteString(w, "sums")
	}))
	defer proxy.Close()
	withSystemProxy(t, systemProxy{server: proxy.Listener.Addr().String()})
	relay := httptest.NewServer(componentRelayHandler("tok", "http://downloads.example.test/dl"))
	defer relay.Close()
	get := func(path string) (int, string) {
		resp, err := http.Get(relay.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}
	if code, body := get("/tok/video-tools-v1/SHA256SUMS"); code != 200 || body != "sums" || asked != "http://downloads.example.test/dl/video-tools-v1/SHA256SUMS" {
		t.Fatalf("code %d body %q asked %q", code, body, asked)
	}
	for _, bad := range []string{"/no/video-tools-v1/SHA256SUMS", "/tok/..%2f/SHA256SUMS", "/tok/a/b/c", "/tok/a"} {
		if code, _ := get(bad); code != 404 {
			t.Errorf("%s = %d", bad, code)
		}
	}
}

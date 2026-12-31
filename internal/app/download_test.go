package app

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func downloadPayload(t *testing.T, name string, data []byte) string {
	t.Helper()
	b, err := json.Marshal(downloadMessage{Name: name, Data: base64.StdEncoding.EncodeToString(data)})
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestSaveDownloadMessageKeepsNamesUnique(t *testing.T) {
	dir := t.TempDir()
	for i, want := range []string{"dsh-session-a.zip", "dsh-session-a (1).zip", "dsh-session-a (2).zip"} {
		path, err := saveDownloadMessage(dir, downloadPayload(t, "dsh-session-a.zip", []byte{byte(i)}))
		if err != nil {
			t.Fatal(err)
		}
		if filepath.Base(path) != want {
			t.Fatalf("save %d went to %s, want %s", i, filepath.Base(path), want)
		}
		got, err := os.ReadFile(path)
		if err != nil || len(got) != 1 || got[0] != byte(i) {
			t.Fatalf("save %d wrote %v, %v", i, got, err)
		}
	}
}

func TestSaveDownloadMessageRejectsBadInput(t *testing.T) {
	dir := t.TempDir()
	if _, err := saveDownloadMessage(dir, "not json"); err == nil {
		t.Fatal("bad JSON accepted")
	}
	if _, err := saveDownloadMessage(dir, `{"name":"a.zip","data":"%%%"}`); err == nil {
		t.Fatal("bad base64 accepted")
	}
}

func TestSafeDownloadName(t *testing.T) {
	for in, want := range map[string]string{
		"dsh-session-a.zip": "dsh-session-a.zip",
		"../../etc/passwd":  "passwd",
		`..\..\evil.exe`:    "evil.exe",
		"a:b?c.txt":         "a_b_c.txt",
		".hidden":           "hidden",
		"":                  "download",
		"   ":               "download",
		"报告 第43周.docx":      "报告 第43周.docx",
	} {
		if got := safeDownloadName(in); got != want {
			t.Errorf("safeDownloadName(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestHandleDownloadMessageClaimsOnlyItsOwn(t *testing.T) {
	if handleDownloadMessage("qiao:sign-out") {
		t.Fatal("claimed another message")
	}
	if !handleDownloadMessage(downloadFailedPrefix + "HTTP 401") {
		t.Fatal("did not claim a failure report")
	}
}

func TestDownloadJSLeavesWebView2Alone(t *testing.T) {
	if !strings.Contains(downloadJS, "window.chrome && window.chrome.webview) return;") {
		t.Fatal("downloadJS must not take over WebView2's own downloads")
	}
	if !strings.Contains(downloadJS, "HTMLAnchorElement.prototype.click") {
		t.Fatal("downloadJS must catch clicks on anchors that are never attached")
	}
	if !strings.Contains(harnessInitJS(), "__qiaoDownloads") {
		t.Fatal("harness init JS must include downloadJS")
	}
}

package app

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestBuildDiagnostics(t *testing.T) {
	dir := t.TempDir()
	logPath := filepath.Join(dir, "qiao.log")
	var b strings.Builder
	for i := 0; i < 500; i++ {
		fmt.Fprintf(&b, "line %d\n", i)
	}
	b.WriteString("GET https://cdn.test/x.zip?sign=SECRETSIGN&e=1\n")
	b.WriteString("Authorization: Bearer abcdefghijklmnop\n")
	b.WriteString("key sk-abcdefghijklmnopqrst used\n")
	b.WriteString("callback ticket=0123456789abcdef0123 key=ZmFrZWtleWZha2VrZXk=\n")
	if err := os.WriteFile(logPath, []byte(b.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	updatePath := filepath.Join(dir, "update.log")
	if err := os.WriteFile(updatePath, []byte("moved qiao.exe\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	out := buildDiagnostics(time.Date(2026, 11, 30, 8, 0, 0, 0, time.UTC), PrepProgress{Stage: "error", Message: "下载失败（https://x.test/a?token=abc）"}, logPath, updatePath)
	for _, want := range []string{"diagnostics", "stage: error", "message: 下载失败", "environment:", "2026-11-30T08:00:00Z", "--- qiao.log (last 400 lines) ---", "--- update.log (last 1 lines) ---", "moved qiao.exe", "https://cdn.test/x.zip"} {
		if !strings.Contains(out, want) {
			t.Fatalf("diagnostics lack %q:\n%s", want, out)
		}
	}
	for _, secret := range []string{"SECRETSIGN", "abcdefghijklmnop", "sk-abcdefghijklmnopqrst", "0123456789abcdef0123", "ZmFrZWtleWZha2VrZXk", "token=abc"} {
		if strings.Contains(out, secret) {
			t.Fatalf("diagnostics leak %q:\n%s", secret, out)
		}
	}
	if strings.Contains(out, "line 99\n") || !strings.Contains(out, "line 499\n") {
		t.Fatal("the tail is not the last 400 lines")
	}
}

// Missing update.log is left out; a missing qiao.log says so.
func TestBuildDiagnosticsWithoutLogs(t *testing.T) {
	dir := t.TempDir()
	out := buildDiagnostics(time.Now(), PrepProgress{Stage: "start"}, filepath.Join(dir, "qiao.log"), filepath.Join(dir, "update.log"))
	if !strings.Contains(out, "--- qiao.log:") || strings.Contains(out, "update.log") {
		t.Fatalf("out = %s", out)
	}
}

func TestTailLinesByteCap(t *testing.T) {
	path := filepath.Join(t.TempDir(), "x.log")
	if err := os.WriteFile(path, []byte("aaaaaaaaaa\nbbbb\ncccc\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	lines, err := tailLines(path, 100, 12)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(lines, "|") != "bbbb|cccc" {
		t.Fatalf("lines = %q, want the cut first line dropped", lines)
	}
}

func TestCopyDiagnosticsMessageIsNotACopyText(t *testing.T) {
	if _, ok := parseCopyMessage(copyDiagnosticsMessage); ok {
		t.Fatalf("%q must not be taken as qiao:copy:<text>", copyDiagnosticsMessage)
	}
	if copyDiagnosticsMessage != "qiao:copy-diagnostics" {
		t.Fatalf("message %q: dsh-qiao-brand posts qiao:copy-diagnostics", copyDiagnosticsMessage)
	}
	text := buildDiagnostics(time.Unix(0, 0), PrepProgress{Stage: diagnosticsRunningStage}, filepath.Join(t.TempDir(), "missing.log"), "")
	if !strings.Contains(text, "stage: running\n") {
		t.Fatalf("stage line missing:\n%s", text)
	}
}

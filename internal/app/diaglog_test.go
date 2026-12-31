package app

import (
	"bytes"
	"fmt"
	"io/fs"
	"log"
	"strings"
	"syscall"
	"testing"
	"time"
)

func captureLog(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	old, flags := log.Writer(), log.Flags()
	log.SetOutput(&buf)
	log.SetFlags(0)
	t.Cleanup(func() { log.SetOutput(old); log.SetFlags(flags) })
	return &buf
}

func TestLogURLStripsQuery(t *testing.T) {
	for in, want := range map[string]string{
		"https://cdn.test/v1/x.zip?sign=abc&t=1": "https://cdn.test/v1/x.zip",
		"https://cdn.test/x.zip#frag":            "https://cdn.test/x.zip",
		"file:///tmp/x.zip":                      "file:///tmp/x.zip",
	} {
		if got := logURL(in); got != want {
			t.Errorf("logURL(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestLogErrNamesTheErrno(t *testing.T) {
	err := fmt.Errorf("rename: %w", &fs.PathError{Op: "rename", Path: "x", Err: syscall.Errno(5)})
	if got := logErr(err); !strings.HasSuffix(got, "(errno 5)") {
		t.Fatalf("logErr = %q", got)
	}
	if got := logErr(fmt.Errorf("plain")); got != "plain" {
		t.Fatalf("logErr = %q", got)
	}
}

func TestSpeedText(t *testing.T) {
	if got := speedText(10<<20, 2*time.Second); got != "10.0 MB in 2s (5.00 MB/s)" {
		t.Fatalf("speedText = %q", got)
	}
}

// An error the prep page shows is logged once, redacted; progress is not.
func TestPrepErrorsAreLoggedOnce(t *testing.T) {
	buf := captureLog(t)
	prepErrorLog.last = ""
	var s prepState
	s.store(PrepProgress{Stage: "download", Message: "正在下载"})
	msg := "下载失败（https://cdn.test/x.zip?sign=secret）"
	s.store(PrepProgress{Stage: "error", Message: msg})
	s.store(PrepProgress{Stage: "error", Message: msg})
	out := buf.String()
	if strings.Count(out, "prep error shown") != 1 {
		t.Fatalf("log = %q, want the error once", out)
	}
	if strings.Contains(out, "secret") || strings.Contains(out, "正在下载") {
		t.Fatalf("log = %q", out)
	}
}

func TestEnvironmentLine(t *testing.T) {
	t.Setenv("HTTPS_PROXY", "http://proxy.test:8080")
	line := environmentLine()
	for _, want := range []string{"Qiao ", "os ", "arch ", "free space", "proxy env set: yes"} {
		if !strings.Contains(line, want) {
			t.Fatalf("environment line %q lacks %q", line, want)
		}
	}
	if strings.Contains(line, "proxy.test") {
		t.Fatal("the proxy address itself is not logged")
	}
}

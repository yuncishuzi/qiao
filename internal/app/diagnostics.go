package app

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// The prep page's 「复制诊断信息」 (copyDiagnosticsEvent): while startup has
// not finished, the user can hand over what qiao.log says without finding the
// file. Everything in it goes through redactLogLine.

const (
	// copyDiagnosticsMessage is posted by 设置 → 关于 Qiao 「诊断信息 → 复制」
	// once the app is up; it is the prep page's event name, sent as a raw
	// webview message instead.
	copyDiagnosticsMessage = copyDiagnosticsEvent
	// diagnosticsRunningStage is the stage line when copied from the running app.
	diagnosticsRunningStage = "running"

	diagTailLines = 400
	diagTailBytes = 200 << 10
)

// buildDiagnostics is the text copied: a header (version, system, time, the
// prep stage and its message), the environment line, then the tails of
// qiao.log and of update.log when there is one.
func buildDiagnostics(now time.Time, p PrepProgress, logPath, updateLogPath string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Qiao %s diagnostics\n", versionText())
	fmt.Fprintf(&b, "os: %s; arch: %s/%s\n", osVersionText(), runtime.GOOS, runtime.GOARCH)
	fmt.Fprintf(&b, "time: %s\n", now.Format(time.RFC3339))
	fmt.Fprintf(&b, "stage: %s\n", p.Stage)
	if msg := strings.TrimSpace(p.Message); msg != "" {
		fmt.Fprintf(&b, "message: %s\n", redactLogLine(msg))
	}
	b.WriteString(redactLogLine(environmentLine()))
	b.WriteString("\n")
	for _, f := range []struct {
		name, path string
		optional   bool
	}{{"qiao.log", logPath, false}, {"update.log", updateLogPath, true}} {
		lines, err := tailLines(f.path, diagTailLines, diagTailBytes)
		if err != nil {
			if !f.optional {
				fmt.Fprintf(&b, "\n--- %s: %v ---\n", f.name, err)
			}
			continue
		}
		fmt.Fprintf(&b, "\n--- %s (last %d lines) ---\n", f.name, len(lines))
		for _, line := range lines {
			b.WriteString(redactLogLine(line))
			b.WriteString("\n")
		}
	}
	return b.String()
}

// tailLines is the last maxLines lines of path, reading at most maxBytes from
// its end (a line cut by that is dropped).
func tailLines(path string, maxLines int, maxBytes int64) ([]string, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return nil, err
	}
	start := fi.Size() - maxBytes
	if start < 0 {
		start = 0
	}
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return nil, err
	}
	b, err := io.ReadAll(f)
	if err != nil {
		return nil, err
	}
	text := strings.ReplaceAll(string(b), "\r\n", "\n")
	if start > 0 {
		if i := strings.IndexByte(text, '\n'); i >= 0 {
			text = text[i+1:]
		}
	}
	text = strings.TrimRight(text, "\n")
	if text == "" {
		return nil, nil
	}
	lines := strings.Split(text, "\n")
	if len(lines) > maxLines {
		lines = lines[len(lines)-maxLines:]
	}
	return lines, nil
}

func currentDiagnostics(p PrepProgress) string {
	return buildDiagnostics(time.Now(), p, logFilePath(), filepath.Join(logDir(), "update.log"))
}

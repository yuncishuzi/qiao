package app

import (
	"errors"
	"fmt"
	"log"
	"os"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"
)

// What qiao.log says about startup, downloads and installs, so a failure can
// be diagnosed from the log alone: the user is never asked to reproduce it.

// errnoText is " (errno N)" for an error carrying a system error number: on
// Windows "Access is denied." alone does not tell ERROR_ACCESS_DENIED (5) from
// a virus-scanner ERROR_VIRUS_INFECTED (225).
func errnoText(err error) string {
	var errno syscall.Errno
	if errors.As(err, &errno) {
		return fmt.Sprintf(" (errno %d)", uintptr(errno))
	}
	return ""
}

// logErr is "%v (errno N)" of err, for log lines.
func logErr(err error) string {
	if err == nil {
		return "<nil>"
	}
	return err.Error() + errnoText(err)
}

// logURL is raw without its query string or fragment (signed URLs carry
// credentials there).
func logURL(raw string) string {
	if i := strings.IndexAny(raw, "?#"); i >= 0 {
		return raw[:i]
	}
	return raw
}

// speedText is "12.3 MB in 4.5s (2.7 MB/s)".
func speedText(bytes int64, took time.Duration) string {
	mb := float64(bytes) / (1 << 20)
	secs := took.Seconds()
	if secs <= 0 {
		return fmt.Sprintf("%.1f MB in %s", mb, took.Round(time.Millisecond))
	}
	return fmt.Sprintf("%.1f MB in %s (%.2f MB/s)", mb, took.Round(time.Millisecond), mb/secs)
}

// prepErrorLog keeps the last prep-page error logged, so one error shown
// again (a re-emit, a redraw) is logged once.
var prepErrorLog struct {
	mu   sync.Mutex
	last string
}

// logPrepError logs an error the prep page shows, with its stage. Install and
// download advice no longer carries the error chain; runtimeInstallAdvice
// logs that itself.
func logPrepError(p PrepProgress) {
	if p.Stage != "error" {
		return
	}
	prepErrorLog.mu.Lock()
	seen := p.Message == prepErrorLog.last
	prepErrorLog.last = p.Message
	prepErrorLog.mu.Unlock()
	if seen {
		return
	}
	log.Printf("prep error shown: %s", redactLogLine(p.Message))
}

// environmentLine is the one line at startup that says what this computer
// is: the first thing anyone asks about a failure report.
func environmentLine() string {
	home, _ := os.UserHomeDir()
	cfgDrive := installDir()
	proxy := "no"
	for _, k := range []string{"HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"} {
		if strings.TrimSpace(os.Getenv(k)) != "" {
			proxy = "yes"
			break
		}
	}
	free := "unknown"
	if n, ok := freeDiskBytes(cfgDrive); ok {
		free = fmt.Sprintf("%.1f GB", float64(n)/(1<<30))
	}
	line := fmt.Sprintf("environment: Qiao %s; os %s; arch %s; free space at %s: %s; non-ASCII profile path: %v; proxy env set: %s",
		versionText(), osVersionText(), runtime.GOARCH, cfgDrive, free, !isASCII(home), proxy)
	if wv := webView2Version(); wv != "" {
		line += "; WebView2 " + wv
	}
	return line
}

func isASCII(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= utf8.RuneSelf {
			return false
		}
	}
	return true
}

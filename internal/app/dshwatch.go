package app

// What a dsh that died or hung leaves behind (user feedback 12-07: 「dsh 运行时
// 静默退出、客户端界面失联，无 dump、无 WER、日志断档」):
//
//   - crash reports: node writes a diagnostic report (JS stack, native stack,
//     heap, libuv handles) into <logs>/dsh-reports on a fatal error (out of
//     memory, abort) or an uncaught exception, and on SIGUSR2 off Windows;
//     environment variables are left out (they carry tokens). The newest
//     dshReportsKept are kept.
//   - exit codes: a Windows crash code reads 0xC0000005 (STATUS_ACCESS_VIOLATION),
//     not 3221225477; a signal is named; how long that dsh ran is said.
//   - a hang watchdog: a dsh that is still running but no longer answers HTTP
//     (event loop stuck) was never noticed — the page just lost its server and
//     qiao.log said nothing. watchDSH asks it every dshWatchEvery; after
//     dshWatchMisses misses in a row it logs, asks for a report and kills dsh,
//     and the supervisor restarts it like any other exit.

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"
)

// dshReportsDir is where node's diagnostic reports for dsh go.
func dshReportsDir() string { return filepath.Join(logDir(), "dsh-reports") }

// dshReportsKept: reports kept at most (one is a few hundred KB).
const dshReportsKept = 5

// withCrashReports adds node's diagnostic-report flags right after the node
// executable. Only for a node launch (Qiao's own runtime: argv[1] is dsh's
// bin.js after any flags); a dsh executable on PATH or DSH_EXE is left alone.
// Flags on the command line, not NODE_OPTIONS: that one is inherited by every
// child dsh starts (shell commands, MCP servers, the user's own node), and an
// older node refuses to start on a flag it does not know.
func withCrashReports(argv []string, dir string) []string {
	if len(argv) < 2 || dir == "" || !isNodeExe(argv[0]) {
		return argv
	}
	flags := []string{
		"--report-on-fatalerror",
		"--report-uncaught-exception",
		"--report-exclude-env",
		"--report-exclude-network",
		"--report-directory=" + dir,
	}
	if runtime.GOOS != "windows" {
		// SIGUSR2 (node's default report signal): the watchdog asks a hung dsh
		// for a report before it kills it. Not supported on Windows.
		flags = append(flags, "--report-on-signal")
	}
	out := make([]string, 0, len(argv)+len(flags))
	out = append(out, argv[0])
	out = append(out, flags...)
	return append(out, argv[1:]...)
}

func isNodeExe(path string) bool {
	base := strings.ToLower(filepath.Base(path))
	return base == "node" || base == "node.exe"
}

// prepareDSHReports makes the reports directory and keeps only the newest
// dshReportsKept reports in it. It returns the directory, or "" when it
// cannot be made (dsh then starts without reports).
func prepareDSHReports() string {
	dir := dshReportsDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		log.Printf("dsh reports: %v", logErr(err))
		return ""
	}
	reports := listDSHReports(dir)
	for i := 0; i+dshReportsKept < len(reports); i++ {
		_ = os.Remove(filepath.Join(dir, reports[i].Name()))
	}
	return dir
}

// listDSHReports: node's report files in dir, oldest first.
func listDSHReports(dir string) []os.FileInfo {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var out []os.FileInfo
	for _, e := range entries {
		if e.IsDir() || !strings.HasPrefix(e.Name(), "report.") || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		if info, err := e.Info(); err == nil {
			out = append(out, info)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ModTime().Before(out[j].ModTime()) })
	return out
}

// newDSHReports: the reports written since since, by name.
func newDSHReports(dir string, since time.Time) []string {
	if dir == "" {
		return nil
	}
	var out []string
	for _, info := range listDSHReports(dir) {
		if !info.ModTime().Before(since) {
			out = append(out, info.Name())
		}
	}
	return out
}

// ntStatusNames: the Windows exit codes a crashed process usually ends with.
var ntStatusNames = map[uint32]string{
	0xC0000005: "STATUS_ACCESS_VIOLATION",
	0xC0000017: "STATUS_NO_MEMORY",
	0xC000001D: "STATUS_ILLEGAL_INSTRUCTION",
	0xC00000FD: "STATUS_STACK_OVERFLOW",
	0xC0000135: "STATUS_DLL_NOT_FOUND",
	0xC0000142: "STATUS_DLL_INIT_FAILED",
	0xC000013A: "STATUS_CONTROL_C_EXIT",
	0xC0000374: "STATUS_HEAP_CORRUPTION",
	0xC0000409: "STATUS_STACK_BUFFER_OVERRUN",
	0xC0000602: "STATUS_FAIL_FAST_EXCEPTION",
}

// exitCodeText writes an exit code: small codes as they are, a Windows crash
// code (NTSTATUS, 0xC…) in hex with its name.
func exitCodeText(code int) string {
	if code < 0xC0000000 || code > 0xFFFFFFFF {
		return itoa0(code)
	}
	text := fmt.Sprintf("0x%08X", uint32(code))
	if name, ok := ntStatusNames[uint32(code)]; ok {
		text += " (" + name + ")"
	}
	return text
}

// roundedDuration: a duration to the second (to the millisecond under one).
func roundedDuration(d time.Duration) string {
	if d < time.Second {
		return fmtStepDuration(d)
	}
	return d.Round(time.Second).String()
}

// itoa0 is itoa for any int (itoa takes no negatives).
func itoa0(n int) string {
	if n < 0 {
		return "-" + itoa(-n)
	}
	return itoa(n)
}

// exitHow says how a process ended when the exit code does not: a signal
// off Windows ("signal: killed"), "" otherwise.
func exitHow(state *os.ProcessState) string {
	if state == nil || state.ExitCode() != -1 {
		return ""
	}
	return state.String()
}

// The hang watchdog's pace. Variables for the tests.
var (
	dshWatchEvery   = 15 * time.Second
	dshWatchTimeout = 10 * time.Second
	dshWatchMisses  = 6
	// dshReportWait: how long a hung dsh gets to write its report before it
	// is killed.
	dshReportWait = 3 * time.Second
)

// dshPingURL is the address the watchdog asks: dsh's own origin, a path it
// does not serve, without the token — any HTTP answer, 404 or 401 included,
// means its event loop is turning.
func dshPingURL(launch string) string {
	u, err := url.Parse(launch)
	if err != nil || u.Host == "" {
		return ""
	}
	return u.Scheme + "://" + u.Host + "/__qiao_alive"
}

// watchDSH asks the dsh at launch whether it still answers until ctx ends.
// A gap between two asks much longer than dshWatchEvery (the computer slept)
// starts the count again. After dshWatchMisses misses in a row it logs,
// asks for a report (onHung, then dshReportWait) and calls kill.
func watchDSH(ctx context.Context, launch string, onHung func(), kill func()) {
	if strings.EqualFold(strings.TrimSpace(os.Getenv("QIAO_DSH_WATCHDOG")), "off") {
		return
	}
	ping := dshPingURL(launch)
	if ping == "" {
		return
	}
	client := &http.Client{Timeout: dshWatchTimeout, Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true}}
	alive := func() bool {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, ping, nil)
		if err != nil {
			return true
		}
		resp, err := client.Do(req)
		if err != nil {
			return false
		}
		_ = resp.Body.Close()
		return true
	}
	misses := 0
	var since time.Time
	last := time.Now().Round(0) // wall clock: a sleep shows up as a gap
	tick := time.NewTicker(dshWatchEvery)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		now := time.Now().Round(0)
		if now.Sub(last) > 3*dshWatchEvery+dshWatchTimeout {
			misses = 0
		}
		last = now
		if alive() {
			if misses >= 2 {
				log.Printf("dsh: answering again after %s", roundedDuration(time.Since(since)))
			}
			misses = 0
			continue
		}
		if ctx.Err() != nil {
			return
		}
		if misses == 0 {
			since = now
		}
		misses++
		if misses == 2 {
			log.Printf("dsh: not answering for %s", roundedDuration(time.Since(since)))
		}
		if misses < dshWatchMisses {
			continue
		}
		log.Printf("dsh: not answering for %s (%d checks); asking for a report and restarting it", roundedDuration(time.Since(since)), misses)
		if onHung != nil {
			onHung()
			select {
			case <-ctx.Done():
				return
			case <-time.After(dshReportWait):
			}
		}
		kill()
		return
	}
}

// killHungDSH kills a dsh the watchdog gave up on; the supervisor sees an
// exit of its own (not one Qiao asked for) and restarts it with the usual
// backoff and crash count.
func killHungDSH(cmd *exec.Cmd) {
	if cmd == nil || cmd.Process == nil {
		return
	}
	killProcessForce(cmd)
}

package app

import (
	"strings"
	"testing"
	"time"
)

func TestRedactLogLine(t *testing.T) {
	for in, want := range map[string]string{
		"Web UI: http://127.0.0.1:51234/?token=abc123def456":                           "Web UI: http://127.0.0.1:51234/?…",
		"open https://kb.example.com/a/b?x=1&code=zz#frag done":                        "open https://kb.example.com/a/b?… done",
		"https://x.example/cb#access_token=eyJhbGciOi":                                 "https://x.example/cb?…",
		"retry with token=abcdef0123456789 later":                                      "retry with token=… later",
		"api_key=sk-live-123 password=hunter2":                                         "api_key=… password=…",
		"access_key=AKID123 secret_key=abc access_token=xyz":                           "access_key=… secret_key=… access_token=…",
		`body {"token":"t1","apiKey": "k2","password":"p","secret":"s","name":"qiao"}`: `body {"token":"…","apiKey": "…","password":"…","secret":"…","name":"qiao"}`,
		"Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc":                               "Authorization: …",
		"cookie: dsh_session=xyz; other=1":                                             "cookie: …",
		"Set-Cookie: a=b":                                                              "Set-Cookie: …",
		"sent Bearer abcdefghijklmnop to upstream":                                     "sent Bearer … to upstream",
		"key sk-abcdefghijklmnopqrstu rejected":                                        "key sk-… rejected",
		"plain line without secrets: listening on 127.0.0.1:51234":                     "plain line without secrets: listening on 127.0.0.1:51234",
		"Error: ENOENT: no such file, open 'C:\\Users\\a\\x.json'":                     "Error: ENOENT: no such file, open 'C:\\Users\\a\\x.json'",
		"    at Object.<anonymous> (file:///C:/dsh/lib/index.js:10:5)":                 "    at Object.<anonymous> (file:///C:/dsh/lib/index.js:10:5)",
	} {
		if got := redactLogLine(in); got != want {
			t.Errorf("redactLogLine(%q)\n got %q\nwant %q", in, got, want)
		}
	}
}

func TestDSHExitReport(t *testing.T) {
	got := dshExitReport(dshExit{code: 3221225477, after: 2*time.Hour + 3*time.Minute + 400*time.Millisecond, reports: []string{"report.1.json"}}, true, 2, false, []string{"a", "b"})
	want := "dsh exit: code=0xC0000005 (STATUS_ACCESS_VIOLATION) after=2h3m0s ready=true attempt=2 stopped=false; crash report: report.1.json; last 2 output lines:\n  | a\n  | b"
	if got != want {
		t.Fatalf("report\n%s\nwant\n%s", got, want)
	}
	if got := dshExitReport(dshExit{code: -1}, false, 0, true, nil); got != "dsh exit: code=-1 ready=false attempt=0 stopped=true; no output" {
		t.Fatalf("empty report %q", got)
	}
	if got := dshExitReport(dshExit{code: -1, how: "signal: killed"}, true, 0, false, nil); got != "dsh exit: code=-1 (signal: killed) ready=true attempt=0 stopped=false; no output" {
		t.Fatalf("signal report %q", got)
	}
}

// The tail keeps the last dshTailLines lines, redacted on the way in.
func TestDSHNoteOutputTail(t *testing.T) {
	d := &DSH{}
	d.noteOutput("ready at http://127.0.0.1:1/?token=secret")
	for i := 0; i < dshTailLines; i++ {
		d.noteOutput("line " + itoa(i))
	}
	if len(d.tail) != dshTailLines || d.tail[0] != "line 0" || d.tail[dshTailLines-1] != "line "+itoa(dshTailLines-1) {
		t.Fatalf("tail = %v", d.tail)
	}
	d2 := &DSH{}
	d2.noteOutput("ready at http://127.0.0.1:1/?token=secret")
	if strings.Contains(d2.lastOutput(), "secret") {
		t.Fatalf("token kept: %s", d2.lastOutput())
	}
}

func TestDSHLogForwarder(t *testing.T) {
	clock := time.Date(2026, 12, 14, 18, 0, 0, 0, time.UTC)
	f := dshLogForwarder{now: func() time.Time { return clock }}
	for _, c := range []struct {
		line string
		want bool
	}{
		// dsh-qiao-log's lines, whatever the plugin.
		{"[qiao-log] qiao-kb warn: qiao-kb: distill failed: 502", true},
		{"[qiao-log] qiao-remote warn: [qiao-remote] slow read 1200ms", true},
		{"[qiao-log] qiao-bot warn: ds-bot: the other dsh has closed; this one now saves the Bot team", true},
		{`[qiao-log] skill-office warn: skill-office: skill "office-docx" is unavailable: ENOENT`, true},
		{"[qiao-log] dsh-feishu error: ws closed: ECONNRESET", true},
		// The startup hook writes the same prefix itself.
		{"[qiao-log] qiao-startup-pack: loads 4/4 hit, resolves 2/5 hit", true},
		// qiao-im's own console lines.
		{"[dsh-im] synced question unavailable: ETIMEDOUT", true},
		{"[dsh-im:feishu] delivery failed [MF-1A2B3C4D]: {}", true},
		// Repeats within logRepeat are dropped, also behind a timestamp.
		{"[dsh-im] synced question unavailable: ETIMEDOUT", false},
		{"2026-12-14 18:00:01 [qiao-log] qiao-kb warn: qiao-kb: distill failed: 502", false},
		// What no longer has a rule of its own, or never had one.
		{"[qiao-remote] slow read 1200ms", false},
		{"[ds-bot] ds-bot: picking up interrupted work failed", false},
		{"qiao-kb: distill failed: 502", false},
		{"[dsh-imx] not ours", false},
		{"dsh web: http://127.0.0.1:1234/?token=abc", false},
		{"plain output", false},
	} {
		if _, got := f.keep(c.line); got != c.want {
			t.Errorf("keep(%q) = %v, want %v", c.line, got, c.want)
		}
	}
	clock = clock.Add(logRepeat)
	if _, ok := f.keep("[dsh-im] synced question unavailable: ETIMEDOUT"); !ok {
		t.Error("repeat after logRepeat dropped")
	}
	// Redacted (a custom model's key in a quoted error) and cut.
	if out, ok := f.keep("[qiao-log] qiao-kb warn: upstream failed: Authorization: Bearer sk-abcdefghijklmnop0123 " + strings.Repeat("x", 3*logLineMax)); !ok || strings.Contains(out, "abcdefghijklmnop0123") || len(out) > logLineMax+len("…") {
		t.Errorf("line not redacted or cut: %d bytes (kept %v)", len(out), ok)
	}
	var many dshLogForwarder
	n := 0
	for i := 0; i < logLimit+5; i++ {
		if _, ok := many.keep("[qiao-log] qiao-kb warn: failure " + itoa(i)); ok {
			n++
		}
	}
	if n != logLimit {
		t.Errorf("forwarded %d lines, want the cap %d", n, logLimit)
	}
}

package app

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// recordChecks collects every step a manual check reports.
func recordChecks() (*[]updateCheckStatus, func(updateCheckStatus)) {
	steps := &[]updateCheckStatus{}
	return steps, func(s updateCheckStatus) { *steps = append(*steps, s) }
}

func checkStates(steps []updateCheckStatus) []string {
	var out []string
	for _, s := range steps {
		if len(out) == 0 || out[len(out)-1] != s.State {
			out = append(out, s.State)
		}
	}
	return out
}

func sameStates(got, want []string) bool {
	if len(got) != len(want) {
		return false
	}
	for i := range got {
		if got[i] != want[i] {
			return false
		}
	}
	return true
}

func testCtx(t *testing.T) context.Context {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	return ctx
}

// A dev build has no channel: the button says so instead of "up to date".
func TestManualCheckDevBuildIsUnavailable(t *testing.T) {
	updateUnderTest(t, "0.1.20", updateChannelFixture(t, "0.1.21", nil))
	UpdateBaseURL = ""
	steps, report := recordChecks()
	s, st := manualUpdateCheck(testCtx(t), "a1", report)
	if s.Version != "" || st.State != checkUnavailable || st.Version != "0.1.20" || st.ID != "a1" {
		t.Fatalf("staged %#v, status %#v", s, st)
	}
	if got := checkStates(*steps); !sameStates(got, []string{checkUnavailable}) {
		t.Fatalf("steps %v", got)
	}
}

func TestManualCheckCurrent(t *testing.T) {
	updateUnderTest(t, "0.1.23", updateChannelFixture(t, "0.1.23", nil))
	steps, report := recordChecks()
	_, st := manualUpdateCheck(testCtx(t), "a2", report)
	if st.State != checkCurrent || st.Version != "0.1.23" {
		t.Fatalf("status %#v", st)
	}
	if got := checkStates(*steps); !sameStates(got, []string{checkChecking, checkCurrent}) {
		t.Fatalf("steps %v", got)
	}
}

// Offline is a failure, not "up to date": the user asked and is waiting.
func TestManualCheckUnreachableFails(t *testing.T) {
	updateUnderTest(t, "0.1.23", fileURL(filepath.Join(t.TempDir(), "absent")))
	// A memo from an earlier check must not answer for the channel either.
	rememberClientVersion("0.1.23")
	_, st := manualUpdateCheck(testCtx(t), "a3", func(updateCheckStatus) {})
	if st.State != checkFailed || st.Error == "" {
		t.Fatalf("status %#v", st)
	}
}

func TestManualCheckDownloadsANewerClient(t *testing.T) {
	updateUnderTest(t, "0.1.23", updateChannelFixture(t, "0.1.24", map[string][]byte{"0.1.24": []byte("client 0.1.24")}))
	steps, report := recordChecks()
	s, st := manualUpdateCheck(testCtx(t), "a4", report)
	if st.State != checkReady || st.Version != "0.1.24" || s.Version != "0.1.24" {
		t.Fatalf("staged %#v, status %#v", s, st)
	}
	if got := checkStates(*steps); !sameStates(got, []string{checkChecking, checkDownloading, checkReady}) {
		t.Fatalf("steps %v", got)
	}
	if staged, ok := readStagedUpdate(); !ok || staged.Version != "0.1.24" {
		t.Fatalf("ready.json %#v ok=%v", staged, ok)
	}
	// The channel memo now knows the release, like a background check would.
	if v := latestClientVersion(testCtx(t)); v != "0.1.24" {
		t.Fatalf("memo %q", v)
	}
}

func TestManualCheckFailedDownload(t *testing.T) {
	updateUnderTest(t, "0.1.23", updateChannelFixture(t, "0.1.24", nil))
	_, st := manualUpdateCheck(testCtx(t), "a5", func(updateCheckStatus) {})
	if st.State != checkFailed || st.Version != "0.1.24" || st.Bytes != 0 || st.Total != 0 {
		t.Fatalf("status %#v", st)
	}
}

// The page polls the file through dsh-qiao-account: it must hold the latest
// step with the request id, written whole.
func TestUpdateCheckFileHoldsTheLatestStep(t *testing.T) {
	updateUnderTest(t, "0.1.23", updateChannelFixture(t, "0.1.23", nil))
	manualUpdateCheck(testCtx(t), "page-7", writeUpdateCheckThrottled())
	b, err := os.ReadFile(updateCheckPath())
	if err != nil {
		t.Fatal(err)
	}
	var st updateCheckStatus
	if err := json.Unmarshal(b, &st); err != nil {
		t.Fatal(err)
	}
	if st.ID != "page-7" || st.State != checkCurrent || st.Version != "0.1.23" {
		t.Fatalf("file %s", b)
	}
	if _, err := os.Stat(updateCheckPath() + ".tmp"); !os.IsNotExist(err) {
		t.Fatalf("temp file left behind: %v", err)
	}
}

// Progress is throttled; a change of state never is.
func TestThrottledWriterKeepsEveryState(t *testing.T) {
	t.Setenv("QIAO_UPDATE_DIR", t.TempDir())
	write := writeUpdateCheckThrottled()
	base := updateCheckStatus{ID: "x", Version: "0.2.0"}
	read := func() updateCheckStatus {
		b, err := os.ReadFile(updateCheckPath())
		if err != nil {
			t.Fatal(err)
		}
		var st updateCheckStatus
		_ = json.Unmarshal(b, &st)
		return st
	}
	for _, s := range []updateCheckStatus{
		{State: checkDownloading, Bytes: 1, Total: 100},
		{State: checkDownloading, Bytes: 2, Total: 100}, // dropped: too soon
	} {
		s.ID, s.Version = base.ID, base.Version
		write(s)
	}
	if got := read(); got.Bytes != 1 {
		t.Fatalf("progress written too often: %#v", got)
	}
	write(updateCheckStatus{ID: "x", Version: "0.2.0", State: checkReady})
	if got := read(); got.State != checkReady {
		t.Fatalf("state change dropped: %#v", got)
	}
}

func TestUpdateCheckNoticeOnlyForMenuChecks(t *testing.T) {
	if _, ok := updateCheckNotice(updateCheckStatus{ID: "page-1", State: checkCurrent, Version: "0.1.23"}); ok {
		t.Fatal("a page check shows its own result")
	}
	if _, ok := updateCheckNotice(updateCheckStatus{ID: updateCheckMenuID, State: checkDownloading}); ok {
		t.Fatal("no notification before the check ends")
	}
	for _, state := range []string{checkCurrent, checkReady, checkFailed, checkUnavailable} {
		req, ok := updateCheckNotice(updateCheckStatus{ID: updateCheckMenuID, State: state, Version: "0.1.24"})
		if !ok || req.Title == "" {
			t.Fatalf("%s: %#v ok=%v", state, req, ok)
		}
	}
}

// A request on checkNow runs at once inside the loop (the scheduled first
// check is still far off) and reports through both callbacks.
func TestUpdateLoopRunsAManualCheck(t *testing.T) {
	updateUnderTest(t, "0.1.23", updateChannelFixture(t, "0.1.24", map[string][]byte{"0.1.24": []byte("client 0.1.24")}))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	checkNow := make(chan string, 1)
	staged := make(chan string, 1)
	checked := make(chan updateCheckStatus, 1)
	go runUpdateLoop(ctx, checkNow, func(s stagedUpdate) { staged <- s.Version }, func(st updateCheckStatus) { checked <- st })
	checkNow <- updateCheckMenuID
	select {
	case st := <-checked:
		if st.State != checkReady || st.ID != updateCheckMenuID {
			t.Fatalf("checked %#v", st)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("manual check did not run")
	}
	if v := <-staged; v != "0.1.24" {
		t.Fatalf("staged %q", v)
	}
}

func TestCheckUpdateMessage(t *testing.T) {
	// No app: the message is recognised and dropped without panicking.
	handleRawWebviewMessage(nil, checkUpdatePrefix+"abc")
	handleRawWebviewMessage(nil, checkUpdatePrefix)
}

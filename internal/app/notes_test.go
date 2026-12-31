package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const notesFixture = `{"updated":"2026-12-01T00:00:00Z","versions":[
 {"version":"0.1.83","versions":["0.1.83"],"date":"2026-12-02","groups":[
   {"type":"修复","items":["修了 83。"]},{"type":"新增","items":["加了 83。"]}]},
 {"version":"0.1.82","versions":["0.1.82"],"date":"2026-12-01","groups":[
   {"type":"新增","items":["加了 82。","共同的。"]},{"type":"优化","items":["快了 82。"]},{"type":"其他","items":["杂项。"]}]},
 {"version":"0.1.81","versions":["0.1.81","0.1.80"],"date":"2026-11-30","groups":[
   {"type":"新增","items":["共同的。","加了 81。"]},{"type":"修复","items":["修了 81。"]}]},
 {"version":"0.1.79","versions":["0.1.79"],"date":"2026-11-29","groups":[{"type":"新增","items":["老的。"]}]}]}`

func TestSelectNotes(t *testing.T) {
	n, err := parseClientNotes([]byte(notesFixture))
	if err != nil {
		t.Fatal(err)
	}
	got := selectNotes(n, "0.1.80", "0.1.82")
	want := []NoteGroup{
		{Type: "新增", Items: []string{"加了 82。", "共同的。", "加了 81。"}},
		{Type: "优化", Items: []string{"快了 82。"}},
		{Type: "修复", Items: []string{"修了 81。"}},
		{Type: "其他", Items: []string{"杂项。"}},
	}
	// 0.1.80 is the running version, but the 0.1.81/0.1.80 entry also covers
	// 0.1.81, so it is included; 0.1.83 is newer than offered, 0.1.79 older.
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
	if g := selectNotes(n, "0.1.82", "0.1.82"); g != nil {
		t.Fatalf("current == offered should have no notes, got %+v", g)
	}
	if g := selectNotes(n, "0.1.90", "0.1.95"); g != nil {
		t.Fatalf("nothing in range should have no notes, got %+v", g)
	}
	// Newest entry first inside a group; types in the fixed order.
	got = selectNotes(n, "0.1.81", "0.1.83")
	want = []NoteGroup{
		{Type: "新增", Items: []string{"加了 83。", "加了 82。", "共同的。"}},
		{Type: "优化", Items: []string{"快了 82。"}},
		{Type: "修复", Items: []string{"修了 83。"}},
		{Type: "其他", Items: []string{"杂项。"}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
}

func TestSelectNotesEntryWithoutVersionsArray(t *testing.T) {
	n, _ := parseClientNotes([]byte(`{"versions":[{"version":"0.2.0","groups":[{"type":"新增","items":["x"]}]}]}`))
	if g := selectNotes(n, "0.1.9", "0.2.0"); len(g) != 1 {
		t.Fatalf("got %+v", g)
	}
}

func resetNotesCache() {
	notesMu.Lock()
	notesFor, notesCached, notesTried, notesOK, notesInflight, notesLoadedHook = "", nil, time.Time{}, false, false, nil
	updatedFromOnce, updatedFromVer = sync.Once{}, ""
	notesMu.Unlock()
}

func waitNotes(t *testing.T) {
	t.Helper()
	for i := 0; i < 400; i++ {
		notesMu.Lock()
		busy := notesInflight
		notesMu.Unlock()
		if !busy {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("notes fetch did not finish")
}

func TestPrefetchUpdateNotes(t *testing.T) {
	resetNotesCache()
	t.Cleanup(resetNotesCache)
	t.Setenv("QIAO_UPDATE_DIR", filepath.Join(t.TempDir(), "update"))
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		_, _ = w.Write([]byte(notesFixture))
	}))
	defer srv.Close()
	t.Setenv("DSH_CLIENT_BASE_URL", srv.URL)
	prev := Version
	Version = "0.1.80"
	defer func() { Version = prev }()
	loaded := make(chan string, 4)
	notesLoadedHook = func(v string) { loaded <- v }

	prefetchUpdateNotes("0.1.82")
	if v := <-loaded; v != "0.1.82" {
		t.Fatal(v)
	}
	waitNotes(t)
	prefetchUpdateNotes("0.1.82")
	waitNotes(t)
	if hits.Load() != 1 {
		t.Fatalf("expected one fetch (cached), got %d", hits.Load())
	}
	got := cachedUpdateNotes("0.1.82")
	if len(got) != 4 || got[0].Type != "新增" || cachedUpdateNotes("0.1.99") != nil {
		t.Fatalf("notes = %+v", got)
	}
	c := newUpdateCapsule()
	c.show("0.1.82")
	if p := c.progress(); !reflect.DeepEqual(p.Notes, got) || p.Stage != prepOfferStage {
		t.Fatalf("progress notes = %+v", p.Notes)
	}
}

func TestPrefetchDoesNotBlockAndFailureIsNotRefetched(t *testing.T) {
	resetNotesCache()
	t.Cleanup(resetNotesCache)
	t.Setenv("QIAO_UPDATE_DIR", filepath.Join(t.TempDir(), "update"))
	var hits atomic.Int32
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		<-release
		http.NotFound(w, r)
	}))
	defer srv.Close()
	t.Setenv("DSH_CLIENT_BASE_URL", srv.URL)
	start := time.Now()
	prefetchUpdateNotes("0.1.82")
	if time.Since(start) > 500*time.Millisecond {
		t.Fatal("prefetch blocked on a hung notes file")
	}
	close(release)
	waitNotes(t)
	prefetchUpdateNotes("0.1.82") // failed just now: not refetched within notesRetryAfter
	waitNotes(t)
	if hits.Load() != 1 {
		t.Fatalf("hits = %d", hits.Load())
	}
	if cachedUpdateNotes("0.1.82") != nil {
		t.Fatal("failure should leave no notes")
	}
	notesMu.Lock()
	notesTried = time.Now().Add(-notesRetryAfter - time.Minute)
	notesMu.Unlock()
	prefetchUpdateNotes("0.1.82")
	waitNotes(t)
	if hits.Load() != 2 {
		t.Fatalf("expected a retry after the interval, hits = %d", hits.Load())
	}
}

func TestFetchUpdateNotesBrokenJSON(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "client-latest"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "client-latest", "client-notes.json"), []byte("{nope"), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DSH_CLIENT_BASE_URL", "file://"+dir)
	if g, ok := fetchUpdateNotes(context.Background(), "0.1.82"); ok || g != nil {
		t.Fatalf("got %+v %v", g, ok)
	}
}

func TestBuildNotesFile(t *testing.T) {
	n, _ := parseClientNotes([]byte(notesFixture))
	f := buildNotesFile(n, "0.1.81", "0.1.83", "0.1.79")
	if f.Staged == nil || f.Staged.Version != "0.1.83" || f.Staged.From != "0.1.81" || f.Staged.Groups[0].Items[0] != "加了 83。" {
		t.Fatalf("staged = %+v", f.Staged)
	}
	if f.Updated == nil || f.Updated.From != "0.1.79" || f.Updated.To != "0.1.81" {
		t.Fatalf("updated = %+v", f.Updated)
	}
	if len(f.Recent) != 4 || f.Recent[0].Version != "0.1.83" || f.Recent[2].Version != "0.1.81" {
		t.Fatalf("recent = %+v", f.Recent)
	}
	// The About page's 更新日志 shows every version an entry covers.
	if !reflect.DeepEqual(f.Recent[2].Versions, []string{"0.1.81", "0.1.80"}) || f.Recent[0].Versions != nil {
		t.Fatalf("recent versions = %+v", f.Recent)
	}
	// Fresh install (no previous version) and nothing staged: only "recent".
	f = buildNotesFile(n, "0.1.81", "", "")
	if f.Staged != nil || f.Updated != nil || len(f.Recent) == 0 {
		t.Fatalf("fresh = %+v", f)
	}
}

func TestUpdatedFromVersion(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("QIAO_UPDATE_DIR", filepath.Join(dir, "update"))
	prev := Version
	defer func() { Version = prev; updatedFromOnce = sync.Once{}; updatedFromVer = "" }()
	run := func(cur string) string {
		Version = cur
		updatedFromOnce, updatedFromVer = sync.Once{}, ""
		return updatedFromVersion()
	}
	if got := run("0.1.83"); got != "" { // fresh install
		t.Fatalf("fresh install: %q", got)
	}
	if got := run("0.1.83"); got != "" { // relaunch
		t.Fatalf("relaunch: %q", got)
	}
	if got := run("0.1.84"); got != "0.1.83" {
		t.Fatalf("after update: %q", got)
	}
	if got := run("0.1.84"); got != "" { // seen already
		t.Fatalf("second launch: %q", got)
	}
}

func TestWriteNotesFile(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("QIAO_UPDATE_DIR", filepath.Join(dir, "update"))
	prev := Version
	Version = "0.1.81"
	defer func() { Version = prev }()
	n, _ := parseClientNotes([]byte(notesFixture))
	writeNotesFile(n, "0.1.83")
	b, err := os.ReadFile(filepath.Join(dir, "update-notes.json"))
	if err != nil {
		t.Fatal(err)
	}
	var f updateNotesFile
	if err := json.Unmarshal(b, &f); err != nil || f.Staged == nil || f.Staged.Version != "0.1.83" {
		t.Fatalf("%s %v", b, err)
	}
}

package app

// Release notes for the update offer. scripts/release.sh builds
// client-latest/client-notes.json from CHANGELOG.md (format documented in
// scripts/changelog/lib.mjs):
//
//	{"updated":"…","versions":[{"version":"0.1.81","versions":["0.1.81","0.1.80"],
//	  "date":"2026-11-30","groups":[{"type":"新增","items":["…"]}]}]}
//
// When an update is found the client fetches that file from the same base as
// client.json, keeps the entries newer than the running version and not newer
// than the offered one, and merges them into groups in the order 新增, 优化,
// 修复 (other types after), newest entry first within a group.
//
// The result reaches the UI as PrepProgress.Notes (JSON key "notes"):
//
//	"notes": [{"type": "新增", "items": ["…", "…"]}, {"type": "优化", "items": [...]}]
//
// An empty or missing "notes" means: no notes (fetch failed, the file is
// older than the offer, offline). Notes never block or delay an update.
//
// Production updates are silent (update.go): the sidebar's 「重启以更新」 button
// is the offer. So the same fetch also writes update-notes.json (next to the
// update directory, path in env QIAO_UPDATE_NOTES_FILE, read live by
// dsh-qiao-account's GET /qiao-account/v1/update as "notes"):
//
//	{"staged":  {"version":"0.1.84","from":"0.1.83","groups":[NoteGroup…]},   // downloaded, not installed
//	 "updated": {"from":"0.1.83","to":"0.1.84","groups":[NoteGroup…]},        // first launch after an update
//	 "recent":  [{"version":"0.1.84","date":"2026-12-02","groups":[…]}, …]}   // newest few, for 更新日志 (About page)
//
// "updated" exists only when last-version (same directory) named an older
// version than the one running, so a fresh install never has it.

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// NoteGroup is one group of release notes: Type is "新增", "优化", "修复" or
// another heading from CHANGELOG.md; Items are plain user-facing sentences.
type NoteGroup struct {
	Type  string   `json:"type"`
	Items []string `json:"items"`
}

const (
	clientNotesFile    = "client-notes.json"
	clientNotesPath    = clientChannelTag + "/" + clientNotesFile
	clientNotesTimeout = 8 * time.Second
	clientNotesMaxSize = 512 << 10
)

type clientNotesEntry struct {
	Version  string      `json:"version"`
	Versions []string    `json:"versions"`
	Date     string      `json:"date"`
	Groups   []NoteGroup `json:"groups"`
}

type clientNotes struct {
	Updated  string             `json:"updated"`
	Versions []clientNotesEntry `json:"versions"`
}

func (e clientNotesEntry) all() []string {
	if len(e.Versions) > 0 {
		return e.Versions
	}
	if e.Version != "" {
		return []string{e.Version}
	}
	return nil
}

func (e clientNotesEntry) newest() string {
	newest := ""
	for _, v := range e.all() {
		if newest == "" || compareDSHVersion(v, newest) > 0 {
			newest = v
		}
	}
	return newest
}

// inRange reports whether any version the entry covers is newer than current
// and not newer than offered.
func (e clientNotesEntry) inRange(current, offered string) bool {
	for _, v := range e.all() {
		if compareDSHVersion(v, current) > 0 && compareDSHVersion(v, offered) <= 0 {
			return true
		}
	}
	return false
}

func parseClientNotes(b []byte) (clientNotes, error) {
	var n clientNotes
	err := json.Unmarshal(b, &n)
	return n, err
}

// selectNotes merges the entries between current (exclusive) and offered
// (inclusive) into note groups; nil when there is nothing to show.
func selectNotes(n clientNotes, current, offered string) []NoteGroup {
	var picked []clientNotesEntry
	for _, e := range n.Versions {
		if e.inRange(current, offered) {
			picked = append(picked, e)
		}
	}
	sort.SliceStable(picked, func(i, j int) bool {
		return compareDSHVersion(picked[i].newest(), picked[j].newest()) > 0
	})
	order := []string{"新增", "优化", "修复"}
	byType := map[string][]string{}
	seen := map[string]bool{}
	for _, e := range picked {
		for _, g := range e.Groups {
			t := strings.TrimSpace(g.Type)
			if t == "" {
				continue
			}
			if _, ok := byType[t]; !ok {
				byType[t] = nil
				known := false
				for _, o := range order {
					known = known || o == t
				}
				if !known {
					order = append(order, t)
				}
			}
			for _, it := range g.Items {
				it = strings.TrimSpace(it)
				if it == "" || seen[t+"\x00"+it] {
					continue
				}
				seen[t+"\x00"+it] = true
				byType[t] = append(byType[t], it)
			}
		}
	}
	var out []NoteGroup
	for _, t := range order {
		if items := byType[t]; len(items) > 0 {
			out = append(out, NoteGroup{Type: t, Items: items})
		}
	}
	return out
}

const notesRetryAfter = 30 * time.Minute

var (
	notesMu       sync.Mutex
	notesFor      string // offered version the cached notes were selected for
	notesCached   []NoteGroup
	notesTried    time.Time // when notesFor was last fetched (success or not)
	notesOK       bool
	notesInflight bool
	// notesLoadedHook runs (off the update path) when a fetch for version
	// found notes, so the offer can be emitted again with them.
	notesLoadedHook func(version string)
)

// cachedUpdateNotes returns the notes loaded for offered, if any.
func cachedUpdateNotes(offered string) []NoteGroup {
	notesMu.Lock()
	defer notesMu.Unlock()
	if notesFor != offered {
		return nil
	}
	return notesCached
}

// prefetchUpdateNotes starts a background fetch of the notes for offered and
// returns at once: notes must never sit on the update or install path (whose
// deadlines they would eat). A version already fetched is not fetched again; a
// failed fetch is retried only after notesRetryAfter.
func prefetchUpdateNotes(offered string) {
	if offered == "" || len(clientReleaseBases()) == 0 {
		return
	}
	notesMu.Lock()
	if notesInflight || (notesFor == offered && (notesOK || time.Since(notesTried) < notesRetryAfter)) {
		notesMu.Unlock()
		return
	}
	notesInflight = true
	notesMu.Unlock()
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), clientNotesTimeout)
		defer cancel()
		groups, ok := fetchUpdateNotes(ctx, offered)
		notesMu.Lock()
		notesFor, notesCached, notesTried, notesOK, notesInflight = offered, groups, time.Now(), ok, false
		hook := notesLoadedHook
		notesMu.Unlock()
		if len(groups) > 0 && hook != nil {
			hook(offered)
		}
	}()
}

// fetchUpdateNotes reads client-notes.json from the first base that answers
// and selects the notes for the update from the running shell to offered.
func fetchUpdateNotes(ctx context.Context, offered string) ([]NoteGroup, bool) {
	for _, base := range clientReleaseBases() {
		n, err := fetchClientNotesFrom(ctx, base+"/"+clientNotesPath)
		if err != nil {
			log.Printf("client notes: %v", err)
			continue
		}
		writeNotesFile(n, offered)
		return selectNotes(n, shellVersion(), offered), true
	}
	return nil, false
}

func fetchClientNotesFrom(ctx context.Context, url string) (clientNotes, error) {
	body, _, err := openRemote(ctx, url)
	if err != nil {
		return clientNotes{}, err
	}
	defer body.Close()
	b, err := io.ReadAll(io.LimitReader(body, clientNotesMaxSize))
	if err != nil {
		return clientNotes{}, err
	}
	return parseClientNotes(b)
}

const (
	updateNotesFileName = "update-notes.json"
	lastVersionFileName = "last-version"
	// recentNotesCount: the About page's 更新日志 (dsh-qiao-brand) lists these;
	// client-notes.json carries about ten. dsh-qiao-account RECENT_NOTES_MAX.
	recentNotesCount = 10
)

// notesFilePath sits beside the update directory, not in it: clearStaleUpdate
// and replaceUpdateDir remove that one.
func updateNotesPath() string { return filepath.Join(filepath.Dir(updateDir()), updateNotesFileName) }

func lastVersionPath() string { return filepath.Join(filepath.Dir(updateDir()), lastVersionFileName) }

type stagedNotes struct {
	Version string      `json:"version"`
	From    string      `json:"from"`
	Groups  []NoteGroup `json:"groups"`
}

type updatedNotes struct {
	From   string      `json:"from"`
	To     string      `json:"to"`
	Groups []NoteGroup `json:"groups"`
}

type recentNotes struct {
	Version string `json:"version"`
	// Versions: every version the entry covers, newest first (one CHANGELOG
	// section can cover several), when more than one.
	Versions []string    `json:"versions,omitempty"`
	Date     string      `json:"date"`
	Groups   []NoteGroup `json:"groups"`
}

type updateNotesFile struct {
	Staged  *stagedNotes  `json:"staged,omitempty"`
	Updated *updatedNotes `json:"updated,omitempty"`
	Recent  []recentNotes `json:"recent,omitempty"`
}

var (
	updatedFromOnce sync.Once
	updatedFromVer  string
)

// updatedFromVersion is the version this client replaced, when this launch is
// the first one after an update ("" on a fresh install, a relaunch of the same
// version, or a downgrade). It reads and rewrites last-version once per process.
func updatedFromVersion() string {
	updatedFromOnce.Do(func() {
		cur := shellVersion()
		if cur == "" {
			return
		}
		prev := ""
		if b, err := os.ReadFile(lastVersionPath()); err == nil {
			prev = strings.TrimSpace(string(b))
		}
		if prev != cur {
			if err := os.MkdirAll(filepath.Dir(lastVersionPath()), 0o755); err == nil {
				_ = os.WriteFile(lastVersionPath(), []byte(cur+"\n"), 0o644)
			}
		}
		if prev != "" && shouldOfferDSHUpdate(prev, cur) {
			updatedFromVer = prev
		}
	})
	return updatedFromVer
}

// buildNotesFile assembles update-notes.json for the running shell; staged is
// the version downloaded and waiting ("" when none).
func buildNotesFile(n clientNotes, current, staged, from string) updateNotesFile {
	var f updateNotesFile
	if staged != "" && shouldOfferDSHUpdate(current, staged) {
		if g := selectNotes(n, current, staged); len(g) > 0 {
			f.Staged = &stagedNotes{Version: staged, From: current, Groups: g}
		}
	}
	if from != "" {
		if g := selectNotes(n, from, current); len(g) > 0 {
			f.Updated = &updatedNotes{From: from, To: current, Groups: g}
		}
	}
	for _, e := range n.Versions {
		if len(f.Recent) >= recentNotesCount {
			break
		}
		if len(e.Groups) > 0 {
			r := recentNotes{Version: e.newest(), Date: e.Date, Groups: e.Groups}
			if len(e.Versions) > 1 {
				r.Versions = append([]string(nil), e.Versions...)
			}
			f.Recent = append(f.Recent, r)
		}
	}
	return f
}

// writeNotesFile publishes the notes for the plugin side. Best effort.
func writeNotesFile(n clientNotes, offered string) {
	staged := ""
	if s, ok := readStagedUpdate(); ok {
		staged = s.Version
	} else if shouldOfferDSHUpdate(shellVersion(), offered) {
		staged = offered
	}
	b, err := json.Marshal(buildNotesFile(n, shellVersion(), staged, updatedFromVersion()))
	if err != nil {
		return
	}
	path := updateNotesPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err == nil {
		_ = os.Rename(tmp, path)
	}
}

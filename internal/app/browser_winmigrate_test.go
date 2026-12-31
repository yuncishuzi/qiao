package app

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

const (
	legacyDefaultID = "0f8fad5b-d9cb-469f-a165-70867728950e"
	legacyOtherID   = "7c9e6679-7425-40de-944b-e07fc1f90ae7"
)

func TestWinLegacyDecide(t *testing.T) {
	cases := []struct {
		name string
		s    winLegacyState
		want winLegacyPlan
	}{
		{"old data, no profile folder: move to the default profile's UUID",
			winLegacyState{LegacyData: true, DefaultID: legacyDefaultID},
			winLegacyPlan{Move: true, Mark: true, Target: legacyDefaultID}},
		{"no old data: only mark, nothing moves",
			winLegacyState{DefaultID: legacyDefaultID},
			winLegacyPlan{Mark: true, Target: legacyDefaultID}},
		{"profile folder exists: never overwritten",
			winLegacyState{LegacyData: true, TargetExists: true, DefaultID: legacyDefaultID},
			winLegacyPlan{Mark: true, Target: legacyDefaultID}},
		{"marked: nothing ever again",
			winLegacyState{Marked: true, LegacyData: true, DefaultID: legacyDefaultID},
			winLegacyPlan{}},
		{"no default profile: nothing, not marked",
			winLegacyState{LegacyData: true},
			winLegacyPlan{}},
		{"bad default profile ID: nothing, not marked",
			winLegacyState{LegacyData: true, DefaultID: "../Default"},
			winLegacyPlan{}},
	}
	for _, c := range cases {
		got := winLegacyDecide(c.s)
		got.Why = ""
		if got != c.want {
			t.Errorf("%s: winLegacyDecide(%+v) = %+v, want %+v", c.name, c.s, got, c.want)
		}
	}
}

// legacyDir makes a data folder: EBWebView/Default with a cookie file when
// old, and the named profile folders with one of their own.
func legacyDir(t *testing.T, old bool, profiles ...string) string {
	t.Helper()
	dir := t.TempDir()
	write := func(rel, data string) {
		p := filepath.Join(dir, "EBWebView", rel)
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("Local State", "{}")
	if old {
		write(filepath.Join("Default", "Network", "Cookies"), "old sign-in")
	}
	for _, id := range profiles {
		write(filepath.Join(id, "Network", "Cookies"), "cookies of "+id)
	}
	return dir
}

func readProfileCookies(t *testing.T, dir, profile string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(dir, "EBWebView", profile, "Network", "Cookies"))
	if err != nil {
		return ""
	}
	return string(b)
}

func legacyExists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

func TestWinMigrateLegacyMovesOnce(t *testing.T) {
	dir := legacyDir(t, true, legacyOtherID)
	plan, err := winMigrateLegacyProfile(dir, legacyDefaultID, winLegacyOSOps)
	if err != nil || !plan.Move {
		t.Fatalf("first run = %+v, %v; want a move", plan, err)
	}
	if got := readProfileCookies(t, dir, legacyDefaultID); got != "old sign-in" {
		t.Fatalf("default profile cookies = %q, want the old sign-in", got)
	}
	if legacyExists(filepath.Join(dir, "EBWebView", "Default")) {
		t.Fatal("Default still there after the move")
	}
	if got := readProfileCookies(t, dir, legacyOtherID); got != "cookies of "+legacyOtherID {
		t.Fatalf("other profile touched: %q", got)
	}
	if !legacyExists(filepath.Join(dir, winLegacyMarker)) {
		t.Fatal("no marker after the move")
	}

	// A Default made later (winViewProfile's fallback) stays where it is,
	// even for a new default profile without a folder.
	if err := os.MkdirAll(filepath.Join(dir, "EBWebView", "Default"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "EBWebView", "Default", "Preferences"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	fresh := "16fd2706-8baf-433b-82eb-8c7fada847da"
	plan, err = winMigrateLegacyProfile(dir, fresh, winLegacyOSOps)
	if err != nil || plan.Move || plan.Mark {
		t.Fatalf("second run = %+v, %v; want nothing", plan, err)
	}
	if legacyExists(filepath.Join(dir, "EBWebView", fresh)) {
		t.Fatal("second run moved Default again")
	}
}

func TestWinMigrateLegacyNoOldData(t *testing.T) {
	// A clean machine: no data folder content at all.
	dir := t.TempDir()
	plan, err := winMigrateLegacyProfile(dir, legacyDefaultID, winLegacyOSOps)
	if err != nil || plan.Move || !plan.Mark {
		t.Fatalf("clean = %+v, %v; want mark only", plan, err)
	}
	if legacyExists(filepath.Join(dir, "EBWebView", legacyDefaultID)) {
		t.Fatal("clean machine got a profile folder")
	}

	// An empty Default (made by WebView2, never used) is not old data.
	dir = legacyDir(t, false)
	if err := os.MkdirAll(filepath.Join(dir, "EBWebView", "Default"), 0o700); err != nil {
		t.Fatal(err)
	}
	plan, err = winMigrateLegacyProfile(dir, legacyDefaultID, winLegacyOSOps)
	if err != nil || plan.Move {
		t.Fatalf("empty Default = %+v, %v; want no move", plan, err)
	}
	if !legacyExists(filepath.Join(dir, "EBWebView", "Default")) || legacyExists(filepath.Join(dir, "EBWebView", legacyDefaultID)) {
		t.Fatal("empty Default was moved")
	}
}

func TestWinMigrateLegacyKeepsExistingProfile(t *testing.T) {
	dir := legacyDir(t, true, legacyDefaultID)
	plan, err := winMigrateLegacyProfile(dir, legacyDefaultID, winLegacyOSOps)
	if err != nil || plan.Move || !plan.Mark {
		t.Fatalf("= %+v, %v; want mark only", plan, err)
	}
	if got := readProfileCookies(t, dir, legacyDefaultID); got != "cookies of "+legacyDefaultID {
		t.Fatalf("existing profile overwritten: %q", got)
	}
	if got := readProfileCookies(t, dir, "Default"); got != "old sign-in" {
		t.Fatalf("Default lost: %q", got)
	}
}

func TestWinMigrateLegacyRenameFails(t *testing.T) {
	dir := legacyDir(t, true)
	ops := winLegacyOps{
		rename:    func(string, string) error { return errors.New("in use") },
		writeFile: winLegacyOSOps.writeFile,
	}
	if _, err := winMigrateLegacyProfile(dir, legacyDefaultID, ops); err == nil {
		t.Fatal("want the rename error")
	}
	if legacyExists(filepath.Join(dir, winLegacyMarker)) {
		t.Fatal("marked although nothing moved")
	}
	if got := readProfileCookies(t, dir, "Default"); got != "old sign-in" {
		t.Fatalf("Default changed: %q", got)
	}
	// The next launch tries again and succeeds.
	if plan, err := winMigrateLegacyProfile(dir, legacyDefaultID, winLegacyOSOps); err != nil || !plan.Move {
		t.Fatalf("retry = %+v, %v; want a move", plan, err)
	}
	if got := readProfileCookies(t, dir, legacyDefaultID); got != "old sign-in" {
		t.Fatalf("after retry: %q", got)
	}
}

func TestWinMigrateLegacyMarkerFailsRollsBack(t *testing.T) {
	dir := legacyDir(t, true)
	ops := winLegacyOps{
		rename:    winLegacyOSOps.rename,
		writeFile: func(string, []byte) error { return errors.New("disk full") },
	}
	if _, err := winMigrateLegacyProfile(dir, legacyDefaultID, ops); err == nil {
		t.Fatal("want the marker error")
	}
	if got := readProfileCookies(t, dir, "Default"); got != "old sign-in" {
		t.Fatalf("not moved back: Default = %q", got)
	}
	if legacyExists(filepath.Join(dir, "EBWebView", legacyDefaultID)) {
		t.Fatal("profile folder left behind after the roll back")
	}
	if plan, err := winMigrateLegacyProfile(dir, legacyDefaultID, winLegacyOSOps); err != nil || !plan.Move {
		t.Fatalf("retry = %+v, %v; want a move", plan, err)
	}
}

func TestWinMigrateLegacyRollBackFails(t *testing.T) {
	// Marker and moving back both fail: the data stays in the profile's
	// folder (where it belongs); the next launch only marks.
	dir := legacyDir(t, true)
	n := 0
	ops := winLegacyOps{
		rename: func(from, to string) error {
			n++
			if n > 1 {
				return errors.New("in use")
			}
			return os.Rename(from, to)
		},
		writeFile: func(string, []byte) error { return errors.New("disk full") },
	}
	if _, err := winMigrateLegacyProfile(dir, legacyDefaultID, ops); err == nil {
		t.Fatal("want an error")
	}
	if got := readProfileCookies(t, dir, legacyDefaultID); got != "old sign-in" {
		t.Fatalf("data lost: %q", got)
	}
	plan, err := winMigrateLegacyProfile(dir, legacyDefaultID, winLegacyOSOps)
	if err != nil || plan.Move || !plan.Mark {
		t.Fatalf("next launch = %+v, %v; want mark only", plan, err)
	}
	if got := readProfileCookies(t, dir, legacyDefaultID); got != "old sign-in" {
		t.Fatalf("data lost after next launch: %q", got)
	}
}

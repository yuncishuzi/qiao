package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeWorkspaceUnit(t *testing.T, file string, paths map[string]string) {
	t.Helper()
	workspaces := map[string]any{}
	var ids []string
	for id, p := range paths {
		ids = append(ids, id)
		workspaces[id] = map[string]any{"path": p, "title": "Qiao", "sessionIds": []string{"session-" + id},
			"createdAt": "2026-11-16T12:36:44.550Z", "updatedAt": "2026-11-16T12:36:44.577Z"}
	}
	doc := map[string]any{
		"unit":   map[string]any{"name": "workspace", "version": 2},
		"global": map[string]any{"initialized": true, "workspaceIds": ids, "archivedSessionIds": []string{}, "pinnedSessionIds": []string{}},
		"tables": map[string]any{"workspaces": workspaces},
	}
	b, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	mustWrite(t, file, string(b)+"\n")
}

func readWorkspaceUnit(t *testing.T, file string) map[string]any {
	t.Helper()
	var doc map[string]any
	if err := json.Unmarshal([]byte(readBody(t, file)), &doc); err != nil {
		t.Fatal(err)
	}
	return doc
}

func recordPath(t *testing.T, doc map[string]any, id string) string {
	t.Helper()
	rec := doc["tables"].(map[string]any)["workspaces"].(map[string]any)[id].(map[string]any)
	return rec["path"].(string)
}

// A moved computer: the homes are in local, a junction (here: nothing) at
// the old place, and the records still name the old place.
func movedTree(t *testing.T) (fakeTree, *layoutState) {
	ft := newFakeTree(t)
	st := &layoutState{Phase: phaseDone, From: ft.from, Install: ft.install, Local: ft.local,
		Steps: map[string]string{"workspaces": stepMoved, "accounts": stepMoved}}
	return ft, st
}

func TestRepointWorkspaceRecordsAfterMove(t *testing.T) {
	ft, st := movedTree(t)
	team := filepath.Join(ft.local, "workspaces", "org_1", "bot", "workspace")
	docs := filepath.Join(ft.root, "Documents")
	mustMkdir(t, team)
	mustMkdir(t, docs)
	file := filepath.Join(ft.local, "workspaces", "org_1", "storages", "workspace.json")
	writeWorkspaceUnit(t, file, map[string]string{
		"team": filepath.Join(ft.from, "workspaces", "org_1", "bot", "workspace"),
		"docs": docs,
	})

	repointWorkspaceRecords(st)

	doc := readWorkspaceUnit(t, file)
	if got := recordPath(t, doc, "team"); got != team {
		t.Fatalf("team workspace = %s, want %s", got, team)
	}
	if got := recordPath(t, doc, "docs"); got != docs {
		t.Fatalf("a folder outside Qiao changed: %s", got)
	}
	rec := doc["tables"].(map[string]any)["workspaces"].(map[string]any)["team"].(map[string]any)
	if rec["title"] != "Qiao" || len(rec["sessionIds"].([]any)) != 1 || rec["createdAt"] != "2026-11-16T12:36:44.550Z" {
		t.Fatalf("record fields lost: %v", rec)
	}
	if doc["unit"].(map[string]any)["version"] != float64(2) || len(doc["global"].(map[string]any)["workspaceIds"].([]any)) != 2 {
		t.Fatalf("unit header or global changed: %v", doc)
	}
	if _, err := os.Stat(file + ".tmp"); !os.IsNotExist(err) {
		t.Fatalf("temp file left behind")
	}

	// A second start finds nothing to do and leaves the file as it is.
	before := readBody(t, file)
	repointWorkspaceRecords(st)
	if readBody(t, file) != before {
		t.Fatal("second run rewrote the file")
	}
}

func TestRepointWorkspaceRecordsAccountHomes(t *testing.T) {
	ft, st := movedTree(t)
	work := filepath.Join(ft.local, "accounts", "acc_1", "org_1", "bot", "workspace")
	mustMkdir(t, work)
	file := filepath.Join(ft.local, "accounts", "acc_1", "org_1", "storages", "workspace.json")
	old := filepath.Join(ft.from, "accounts", "acc_1", "org_1", "bot", "workspace")
	writeWorkspaceUnit(t, file, map[string]string{"team": old})

	// accounts made after the move were never in the old place: no rewrite.
	st.Steps["accounts"] = ""
	repointWorkspaceRecords(st)
	if got := recordPath(t, readWorkspaceUnit(t, file), "team"); got != old {
		t.Fatalf("accounts not moved, yet rewritten: %s", got)
	}

	st.Steps["accounts"] = stepMoved
	repointWorkspaceRecords(st)
	if got := recordPath(t, readWorkspaceUnit(t, file), "team"); got != work {
		t.Fatalf("account home workspace = %s, want %s", got, work)
	}
}

func TestRepointWorkspaceRecordsLeavesAlone(t *testing.T) {
	ft, st := movedTree(t)
	file := filepath.Join(ft.local, "workspaces", "org_1", "storages", "workspace.json")
	gone := filepath.Join(ft.from, "workspaces", "org_1", "gone")
	dup := filepath.Join(ft.from, "workspaces", "org_1", "bot", "workspace")
	team := filepath.Join(ft.local, "workspaces", "org_1", "bot", "workspace")
	mustMkdir(t, team)
	// "fresh" was made after the move under the new folder; "dup" names the
	// same folder by its old path. dsh keeps one record per folder.
	writeWorkspaceUnit(t, file, map[string]string{"gone": gone, "dup": dup, "fresh": team})
	before := readBody(t, file)
	repointWorkspaceRecords(st)
	if readBody(t, file) != before {
		t.Fatal("rewrote a record whose new folder is missing or already named")
	}

	// Workspaces kept in the old place (a move that failed): the old paths are right.
	ft2, st2 := movedTree(t)
	st2.Kept = map[string]string{"workspaces": filepath.Join(ft2.from, "workspaces")}
	mustMkdir(t, filepath.Join(ft2.local, "workspaces", "org_1", "bot", "workspace"))
	file2 := filepath.Join(ft2.local, "workspaces", "org_1", "storages", "workspace.json")
	writeWorkspaceUnit(t, file2, map[string]string{"team": filepath.Join(ft2.from, "workspaces", "org_1", "bot", "workspace")})
	before2 := readBody(t, file2)
	repointWorkspaceRecords(st2)
	if readBody(t, file2) != before2 {
		t.Fatal("rewrote records of a kept folder")
	}
}

func TestRepointWorkspaceRecordsIgnoresCase(t *testing.T) {
	ft, st := movedTree(t)
	team := filepath.Join(ft.local, "workspaces", "org_1", "bot", "workspace")
	mustMkdir(t, team)
	file := filepath.Join(ft.local, "workspaces", "org_1", "storages", "workspace.json")
	old := filepath.Join(ft.from, "workspaces", "org_1", "bot", "workspace")
	old = strings.Replace(old, "Roaming", "ROAMING", 1)
	writeWorkspaceUnit(t, file, map[string]string{"team": old})
	repointWorkspaceRecords(st)
	if got := recordPath(t, readWorkspaceUnit(t, file), "team"); got != team {
		t.Fatalf("team workspace = %s, want %s", got, team)
	}
}

package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func writeTestFile(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func readTestFile(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestApplyStagedRestoreNothingStaged(t *testing.T) {
	home := filepath.Join(t.TempDir(), "org_1")
	writeTestFile(t, filepath.Join(home, "a.txt"), "old")
	applied, err := applyStagedRestore(home, time.Now())
	if applied || err != nil {
		t.Fatalf("applied=%v err=%v", applied, err)
	}
	if readTestFile(t, filepath.Join(home, "a.txt")) != "old" {
		t.Fatal("home changed")
	}
}

func TestApplyStagedRestoreSwapsHomeAndWorkFolders(t *testing.T) {
	root := t.TempDir()
	home := filepath.Join(root, "workspaces", "org_1")
	docs := filepath.Join(root, "Documents", "qiao", "org_1")
	writeTestFile(t, filepath.Join(home, "bot", "state.json"), "old team")
	writeTestFile(t, filepath.Join(home, "bot", "secrets.json"), "this computer's secrets")
	writeTestFile(t, filepath.Join(home, "integrations", "dsh-im", "config.json"), "this computer's IM")
	writeTestFile(t, filepath.Join(home, homeOwnerFile), "acc_1\n")
	writeTestFile(t, filepath.Join(docs, "old.md"), "old file")
	staged := home + restoreDirSuffix
	writeTestFile(t, filepath.Join(staged, "home", "bot", "state.json"), "restored team")
	writeTestFile(t, filepath.Join(staged, "files", "0", "default-workspace", "方案.md"), "restored file")
	plan, _ := json.Marshal(restorePlan{Version: 1, Workspace: "星辰数字", ModelKeysMissing: true, Moves: []restoreMove{{From: "files/0", To: docs}}})
	writeTestFile(t, filepath.Join(staged, "restore.json"), string(plan))
	if !hasStagedRestore(home) {
		t.Fatal("staged restore not seen")
	}

	now := time.Date(2026, 11, 1, 9, 30, 0, 0, time.Local)
	applied, err := applyStagedRestore(home, now)
	if !applied || err != nil {
		t.Fatalf("applied=%v err=%v", applied, err)
	}
	if got := readTestFile(t, filepath.Join(home, "bot", "state.json")); got != "restored team" {
		t.Fatalf("home = %q", got)
	}
	archived := home + ".archived-20261101-093000"
	if got := readTestFile(t, filepath.Join(archived, "bot", "state.json")); got != "old team" {
		t.Fatalf("archived = %q", got)
	}
	// Secrets and IM bindings never travel in a backup: this computer's stay.
	if readTestFile(t, filepath.Join(home, "bot", "secrets.json")) != "this computer's secrets" || readTestFile(t, filepath.Join(home, "integrations", "dsh-im", "config.json")) != "this computer's IM" {
		t.Fatal("local-only data not kept")
	}
	// The old shared home stays this account's after a restore.
	if got := readTestFile(t, filepath.Join(home, homeOwnerFile)); got != "acc_1\n" {
		t.Fatalf("owner file = %q", got)
	}
	if got := readTestFile(t, filepath.Join(docs, "default-workspace", "方案.md")); got != "restored file" {
		t.Fatalf("work folder = %q", got)
	}
	if got := readTestFile(t, filepath.Join(docs+".archived-20261101-093000", "old.md")); got != "old file" {
		t.Fatalf("old work folder = %q", got)
	}
	if _, err := os.Stat(staged); !os.IsNotExist(err) {
		t.Fatalf("staging left behind: %v", err)
	}
	var notice restoredNotice
	if err := json.Unmarshal([]byte(readTestFile(t, filepath.Join(home, restoredNoticeName))), &notice); err != nil {
		t.Fatal(err)
	}
	if !notice.ModelKeysMissing || notice.ArchivedTo != archived || notice.Workspace != "星辰数字" || len(notice.MovedAside) != 1 || len(notice.FailedMoves) != 0 {
		t.Fatalf("notice = %+v", notice)
	}
}

func TestApplyStagedRestoreIgnoresHalfStaged(t *testing.T) {
	home := filepath.Join(t.TempDir(), "org_1")
	writeTestFile(t, filepath.Join(home, "a.txt"), "old")
	// The plugin writes restore.json last: without it nothing is applied.
	writeTestFile(t, filepath.Join(home+restoreDirSuffix, "home", "a.txt"), "new")
	if hasStagedRestore(home) {
		t.Fatal("half-staged restore counted")
	}
	if applied, err := applyStagedRestore(home, time.Now()); applied || err != nil {
		t.Fatalf("applied=%v err=%v", applied, err)
	}
	if readTestFile(t, filepath.Join(home, "a.txt")) != "old" {
		t.Fatal("home changed")
	}
}

func TestApplyStagedRestoreRefusesEscapingMoves(t *testing.T) {
	root := t.TempDir()
	home := filepath.Join(root, "org_1")
	staged := home + restoreDirSuffix
	writeTestFile(t, filepath.Join(staged, "home", "x"), "new")
	writeTestFile(t, filepath.Join(root, "victim", "keep.txt"), "keep")
	plan, _ := json.Marshal(restorePlan{Version: 1, Moves: []restoreMove{{From: "../victim", To: filepath.Join(root, "elsewhere")}, {From: "files/0", To: "relative/path"}}})
	writeTestFile(t, filepath.Join(staged, "restore.json"), string(plan))
	applied, err := applyStagedRestore(home, time.Now())
	if !applied || err != nil {
		t.Fatalf("applied=%v err=%v", applied, err)
	}
	if readTestFile(t, filepath.Join(root, "victim", "keep.txt")) != "keep" {
		t.Fatal("a move escaped the staging folder")
	}
	var notice restoredNotice
	_ = json.Unmarshal([]byte(readTestFile(t, filepath.Join(home, restoredNoticeName))), &notice)
	if len(notice.FailedMoves) != 2 {
		t.Fatalf("notice = %+v", notice)
	}
}

func TestMergeRegistryKeepsTheOtherPart(t *testing.T) {
	reg := map[string]any{}
	_ = json.Unmarshal([]byte(`{
	  "unit": {"name": "workspace", "version": 2},
	  "global": {"initialized": true, "workspaceIds": ["team", "agent", "mixed"], "archivedSessionIds": ["b-old", "a1"], "pinnedSessionIds": []},
	  "tables": {"workspaces": {
	    "team":  {"path": "/home/bot/workspace", "title": "Qiao", "sessionIds": ["b-old"]},
	    "agent": {"path": "/docs/default-workspace", "sessionIds": ["a1", "a2"]},
	    "mixed": {"path": "/code/app", "sessionIds": ["a3", "b-elsewhere"]}
	  }}
	}`), &reg)
	// Restore the Bot team only: this computer's team and its sessions go; the backup's come in.
	mergeRegistry(reg, registryChanges{
		RemoveWorkspaceIDs: []string{"team"},
		RemoveSessionIDs:   []string{"b-old", "b-elsewhere"},
		AddWorkspaces: map[string]map[string]any{
			"team2": {"path": "/home/bot/workspace", "title": "Qiao", "sessionIds": []any{"b1", "b2"}},
			"code":  {"path": "/code/app", "sessionIds": []any{"b3"}},
		},
		WorkspaceOrder:     []string{"team2"},
		ArchivedSessionIDs: []string{"b2"},
	})
	ws := reg["tables"].(map[string]any)["workspaces"].(map[string]any)
	if _, ok := ws["team"]; ok {
		t.Fatal("old team workspace kept")
	}
	// Same path as the removed team: a new entry (the old one is gone).
	if got := stringList(ws["team2"].(map[string]any)["sessionIds"]); len(got) != 2 {
		t.Fatalf("team2 = %v", got)
	}
	// Same path as an existing Agent workspace: sessions join it, no duplicate workspace.
	if _, ok := ws["code"]; ok {
		t.Fatal("duplicate workspace for /code/app")
	}
	if got := stringList(ws["mixed"].(map[string]any)["sessionIds"]); !(len(got) == 2 && got[0] == "a3" && got[1] == "b3") {
		t.Fatalf("mixed = %v", got)
	}
	if got := stringList(ws["agent"].(map[string]any)["sessionIds"]); len(got) != 2 {
		t.Fatalf("agent sessions touched: %v", got)
	}
	global := reg["global"].(map[string]any)
	if got := stringList(global["workspaceIds"]); !(len(got) == 3 && got[0] == "agent" && got[1] == "mixed" && got[2] == "team2") {
		t.Fatalf("order = %v", got)
	}
	if got := stringList(global["archivedSessionIds"]); !(len(got) == 2 && got[0] == "a1" && got[1] == "b2") {
		t.Fatalf("archived = %v", got)
	}
}

func TestApplyStagedRestoreMergesOnePart(t *testing.T) {
	root := t.TempDir()
	home := filepath.Join(root, "org_1")
	writeTestFile(t, filepath.Join(home, "bot", "state.json"), "old team")
	writeTestFile(t, filepath.Join(home, "bot", "secrets.json"), "keep me")
	writeTestFile(t, filepath.Join(home, "sessions", "--p--", "b-old", "log"), "old bot chat")
	writeTestFile(t, filepath.Join(home, "sessions", "--docs--", "a1", "log"), "agent chat")
	writeTestFile(t, filepath.Join(home, "qiao-model.json"), "shared")
	writeTestFile(t, filepath.Join(home, "storages", "workspace.json"), `{"global":{"workspaceIds":["team","agent"]},"tables":{"workspaces":{"team":{"path":"/t","sessionIds":["b-old"]},"agent":{"path":"/d","sessionIds":["a1","a-new"]}}}}`)
	staged := home + restoreDirSuffix
	writeTestFile(t, filepath.Join(staged, "home", "bot", "state.json"), "restored team")
	writeTestFile(t, filepath.Join(staged, "home", "sessions", "--p--", "b1", "log"), "restored bot chat")
	plan, _ := json.Marshal(restorePlan{
		Version:  1,
		Mode:     "merge",
		Incoming: []string{"bot", "sessions/--p--/b1"},
		Replace:  []string{"bot", "sessions/--p--/b-old"},
		Registry: registryChanges{
			RemoveWorkspaceIDs: []string{"team"},
			RemoveSessionIDs:   []string{"b-old"},
			AddWorkspaces:      map[string]map[string]any{"team": {"path": "/t", "sessionIds": []any{"b1"}}},
		},
	})
	writeTestFile(t, filepath.Join(staged, "restore.json"), string(plan))
	now := time.Date(2026, 11, 1, 9, 30, 0, 0, time.Local)
	if applied, err := applyStagedRestore(home, now); !applied || err != nil {
		t.Fatalf("applied=%v err=%v", applied, err)
	}
	archived := home + ".archived-20261101-093000"
	if readTestFile(t, filepath.Join(home, "bot", "state.json")) != "restored team" || readTestFile(t, filepath.Join(home, "sessions", "--p--", "b1", "log")) != "restored bot chat" {
		t.Fatal("bot part not restored")
	}
	if readTestFile(t, filepath.Join(archived, "bot", "state.json")) != "old team" || readTestFile(t, filepath.Join(archived, "sessions", "--p--", "b-old", "log")) != "old bot chat" {
		t.Fatal("old bot part not archived")
	}
	if readTestFile(t, filepath.Join(home, "bot", "secrets.json")) != "keep me" {
		t.Fatal("this computer's secrets went with the replaced team")
	}
	if readTestFile(t, filepath.Join(home, "sessions", "--docs--", "a1", "log")) != "agent chat" || readTestFile(t, filepath.Join(home, "qiao-model.json")) != "shared" {
		t.Fatal("the other part or shared settings changed")
	}
	var reg map[string]any
	_ = json.Unmarshal([]byte(readTestFile(t, filepath.Join(home, "storages", "workspace.json"))), &reg)
	ws := reg["tables"].(map[string]any)["workspaces"].(map[string]any)
	if got := stringList(ws["team"].(map[string]any)["sessionIds"]); len(got) != 1 || got[0] != "b1" {
		t.Fatalf("team = %v", got)
	}
	// a-new was started after the restore was staged: still listed.
	if got := stringList(ws["agent"].(map[string]any)["sessionIds"]); len(got) != 2 {
		t.Fatalf("agent = %v", got)
	}
	if _, err := os.Stat(staged); !os.IsNotExist(err) {
		t.Fatal("staging left behind")
	}
}

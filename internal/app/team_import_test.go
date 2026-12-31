package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// stageTeamImport writes a staged import next to the team home the way
// dsh-qiao-backup stageImport does.
func stageTeamImport(t *testing.T, team string, plan restorePlan, files map[string]string) {
	t.Helper()
	staged := team + restoreDirSuffix
	for rel, body := range files {
		writeTestFile(t, filepath.Join(staged, "home", filepath.FromSlash(rel)), body)
	}
	plan.Version = 1
	plan.Mode = "import"
	b, err := json.Marshal(plan)
	if err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(staged, "restore.json"), string(b))
}

func TestApplyImportAddsWhatTheTeamLacks(t *testing.T) {
	root := filepath.Join(t.TempDir(), "workspaces")
	personal := filepath.Join(root, "org_home")
	team := filepath.Join(root, "org_team")
	writeTestFile(t, filepath.Join(personal, "integrations", "dsh-feishu", "config.json"), `{"bot":"x"}`)
	writeTestFile(t, filepath.Join(team, "skills", "weekly", "SKILL.md"), "team's own")
	writeTestFile(t, filepath.Join(team, "storages", "workspace.json"), `{"tables":{"workspaces":{"ws_team":{"path":"/team","sessionIds":["s_team"]}}},"global":{"workspaceIds":["ws_team"]}}`)

	stageTeamImport(t, team, restorePlan{
		SourceHome:  personal,
		SourceOrgID: "org_home",
		TargetOrgID: "org_team",
		BotMode:     "add",
		Incoming:    []string{"skills/weekly", "skills/notes", "sessions/--p--/s_a"},
		BotIncoming: []string{"bot", "integrations/dsh-feishu", "sessions/--bot--/s_b"},
		IMMove:      []string{"integrations/dsh-feishu"},
		Registry: registryChanges{
			AddWorkspaces:  map[string]map[string]any{"ws_a": {"path": "/a", "sessionIds": []any{"s_a"}}},
			WorkspaceOrder: []string{"ws_a"},
		},
		BotRegistry: registryChanges{
			AddWorkspaces: map[string]map[string]any{"ws_bot": {"path": team + "/bot/workspace", "sessionIds": []any{"s_b"}}},
		},
	}, map[string]string{
		"skills/weekly/SKILL.md":              "personal",
		"skills/notes/SKILL.md":               "notes",
		"sessions/--p--/s_a/log":              "a",
		"sessions/--bot--/s_b/log":            "b",
		"bot/state.json":                      `{"bots":[]}`,
		"integrations/dsh-feishu/config.json": `{"bot":"x"}`,
	})

	applied, err := applyStagedRestore(team, time.Date(2026, 11, 14, 12, 0, 0, 0, time.UTC))
	if !applied || err != nil {
		t.Fatalf("applied=%v err=%v", applied, err)
	}
	if got := readTestFile(t, filepath.Join(team, "skills", "weekly", "SKILL.md")); got != "team's own" {
		t.Fatalf("existing skill overwritten: %q", got)
	}
	for _, rel := range []string{"skills/notes/SKILL.md", "sessions/--p--/s_a/log", "sessions/--bot--/s_b/log", "bot/state.json", "integrations/dsh-feishu/config.json"} {
		if _, err := os.Stat(filepath.Join(team, filepath.FromSlash(rel))); err != nil {
			t.Fatalf("%s not imported: %v", rel, err)
		}
	}
	var reg map[string]any
	if err := json.Unmarshal([]byte(readTestFile(t, filepath.Join(team, "storages", "workspace.json"))), &reg); err != nil {
		t.Fatal(err)
	}
	workspaces := reg["tables"].(map[string]any)["workspaces"].(map[string]any)
	for _, id := range []string{"ws_team", "ws_a", "ws_bot"} {
		if _, ok := workspaces[id]; !ok {
			t.Fatalf("workspace %s missing: %v", id, workspaces)
		}
	}
	// IM moved: the personal copy is out of the way, with a note.
	if _, err := os.Stat(filepath.Join(personal, "integrations", "dsh-feishu")); !os.IsNotExist(err) {
		t.Fatalf("personal IM config still in place: %v", err)
	}
	if _, err := os.Stat(filepath.Join(personal, imMovedDirName, "dsh-feishu", "config.json")); err != nil {
		t.Fatal(err)
	}
	var notice imMovedNotice
	if err := json.Unmarshal([]byte(readTestFile(t, filepath.Join(personal, imMovedDirName, "moved.json"))), &notice); err != nil || notice.TargetOrgID != "org_team" {
		t.Fatalf("notice=%+v err=%v", notice, err)
	}
	var result teamImportResult
	if err := json.Unmarshal([]byte(readTestFile(t, filepath.Join(team, teamImportResultName))), &result); err != nil {
		t.Fatal(err)
	}
	if result.BotMode != "add" || result.Copied != 5 || len(result.Skipped) != 1 || result.Skipped[0] != "skills/weekly" {
		t.Fatalf("result=%+v", result)
	}
	if _, err := os.Stat(team + restoreDirSuffix); !os.IsNotExist(err) {
		t.Fatal("staged import left behind")
	}
}

func TestApplyImportKeepsABotTeamMadeAfterStaging(t *testing.T) {
	root := filepath.Join(t.TempDir(), "workspaces")
	personal := filepath.Join(root, "org_home")
	team := filepath.Join(root, "org_team")
	writeTestFile(t, filepath.Join(personal, "integrations", "dsh-qq", "config.json"), "{}")
	writeTestFile(t, filepath.Join(team, "bot", "state.json"), `{"team":"own"}`)
	stageTeamImport(t, team, restorePlan{
		SourceHome:  personal,
		BotMode:     "add",
		BotIncoming: []string{"bot", "integrations/dsh-qq"},
		IMMove:      []string{"integrations/dsh-qq"},
	}, map[string]string{"bot/state.json": `{"team":"personal"}`, "integrations/dsh-qq/config.json": "{}"})
	if _, err := applyStagedRestore(team, time.Now()); err != nil {
		t.Fatal(err)
	}
	if got := readTestFile(t, filepath.Join(team, "bot", "state.json")); got != `{"team":"own"}` {
		t.Fatalf("bot team replaced: %s", got)
	}
	if _, err := os.Stat(filepath.Join(team, "integrations", "dsh-qq")); !os.IsNotExist(err) {
		t.Fatal("IM config copied although the Bot team was skipped")
	}
	if _, err := os.Stat(filepath.Join(personal, "integrations", "dsh-qq", "config.json")); err != nil {
		t.Fatal("personal IM binding moved although the team kept its own Bot team")
	}
}

func TestApplyImportReplacesTheEmptyBotTeam(t *testing.T) {
	root := filepath.Join(t.TempDir(), "workspaces")
	team := filepath.Join(root, "org_team")
	writeTestFile(t, filepath.Join(team, "bot", "state.json"), `{"team":"empty"}`)
	stageTeamImport(t, team, restorePlan{BotMode: "replace", BotIncoming: []string{"bot"}}, map[string]string{"bot/state.json": `{"team":"personal"}`})
	now := time.Date(2026, 11, 14, 12, 0, 0, 0, time.UTC)
	if _, err := applyStagedRestore(team, now); err != nil {
		t.Fatal(err)
	}
	if got := readTestFile(t, filepath.Join(team, "bot", "state.json")); got != `{"team":"personal"}` {
		t.Fatalf("bot team not replaced: %s", got)
	}
	archived := team + ".archived-" + now.Format("20060102-150405")
	if got := readTestFile(t, filepath.Join(archived, "bot", "state.json")); got != `{"team":"empty"}` {
		t.Fatalf("empty team not archived: %s", got)
	}
}

func TestApplyImportRefusesEscapingPaths(t *testing.T) {
	root := filepath.Join(t.TempDir(), "workspaces")
	team := filepath.Join(root, "org_team")
	stageTeamImport(t, team, restorePlan{BotMode: "skip", Incoming: []string{"../evil", "ok.txt"}}, map[string]string{"ok.txt": "fine"})
	if _, err := applyStagedRestore(team, time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, "evil")); !os.IsNotExist(err) {
		t.Fatal("escaped the home")
	}
	if readTestFile(t, filepath.Join(team, "ok.txt")) != "fine" {
		t.Fatal("ok.txt missing")
	}
}

// Homes are per account now: a personal home under accounts/<account>/ still
// gets its IM bindings moved; anything else is left alone.
func TestIsWorkspaceHome(t *testing.T) {
	for _, dir := range []string{"/q/workspaces/org_1", "/q/accounts/acc_1/org_1"} {
		if !isWorkspaceHome(filepath.FromSlash(dir)) {
			t.Errorf("%s rejected", dir)
		}
	}
	for _, dir := range []string{"/q/other/org_1", "/q/accounts/org_1", "/q/accounts/../org_1", "/q/x/acc_1/org_1", "/q/workspaces/.."} {
		if isWorkspaceHome(filepath.FromSlash(dir)) {
			t.Errorf("%s accepted", dir)
		}
	}
}

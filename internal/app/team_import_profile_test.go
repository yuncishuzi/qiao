package app

import (
	"encoding/json"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

const teamProfileManifest = `{
  "name": "dsh-profile-web",
  "private": true,
  "dependencies": {"@deepseek-ai/dsh-web-app": "0.2.2", "off-plugin": "1.0.0"},
  "dsh": {"profile": {"bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"], "keep": 1}},
  "pnpm": {"x": 1}
}`

const personalProfileManifest = `{
  "name": "dsh-profile-web",
  "dependencies": {"@deepseek-ai/dsh-web-app": "0.2.2", "acmemcp-qiao": "file:C:/pk/acmemcp-qiao-1.0.0.tgz", "off-plugin": "1.0.0", "gone-plugin": "2.0.0", "@scope/tool": "3.0.0"},
  "dsh": {"profile": {"bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "acmemcp-qiao", "off-plugin", "gone-plugin", "@scope/tool"]}}
}`

func profileOf(t *testing.T, home string) (deps map[string]any, bundles []string, doc map[string]any) {
	t.Helper()
	if err := json.Unmarshal([]byte(readTestFile(t, filepath.Join(home, "profiles", "web", "package.json"))), &doc); err != nil {
		t.Fatal(err)
	}
	deps, _ = doc["dependencies"].(map[string]any)
	for _, b := range doc["dsh"].(map[string]any)["profile"].(map[string]any)["bundles"].([]any) {
		bundles = append(bundles, b.(string))
	}
	return deps, bundles, doc
}

// The 远山 import (11-21): the plugin's files came into the team's node_modules,
// but the team's own package.json was kept, so dsh never loaded the plugin.
func TestApplyImportBringsPersonalPluginsIntoTeamProfile(t *testing.T) {
	root := filepath.Join(t.TempDir(), "workspaces")
	personal := filepath.Join(root, "org_home")
	team := filepath.Join(root, "org_team")
	writeTestFile(t, filepath.Join(team, "profiles", "web", "package.json"), teamProfileManifest)
	writeTestFile(t, filepath.Join(team, "profiles", "web", "node_modules", "off-plugin", "package.json"), `{}`)

	stageTeamImport(t, team, restorePlan{SourceHome: personal, SourceOrgID: "org_home", TargetOrgID: "org_team", BotMode: "skip",
		Incoming: []string{
			"profiles/web/package.json",
			"profiles/web/node_modules/acmemcp-qiao/package.json",
			"profiles/web/node_modules/@scope/tool/package.json",
			"profiles/web/node_modules/acmemcp-qiao/dist/index.js",
		},
	}, map[string]string{
		"profiles/web/package.json":                          personalProfileManifest,
		"profiles/web/node_modules/acmemcp-qiao/package.json":  `{"name":"acmemcp-qiao","version":"1.0.0"}`,
		"profiles/web/node_modules/acmemcp-qiao/dist/index.js": "x",
		"profiles/web/node_modules/@scope/tool/package.json": `{"name":"@scope/tool","version":"3.1.4"}`,
	})
	if applied, err := applyStagedRestore(team, time.Date(2026, 11, 21, 9, 15, 0, 0, time.UTC)); !applied || err != nil {
		t.Fatalf("applied=%v err=%v", applied, err)
	}
	deps, bundles, doc := profileOf(t, team)
	for _, name := range []string{"acmemcp-qiao", "@scope/tool"} {
		if !slices.Contains(bundles, name) || deps[name] == nil {
			t.Fatalf("%s not selected in the team profile: deps=%v bundles=%v", name, deps, bundles)
		}
	}
	// A local tgz of the personal workspace: a copy in the team's profile (pnpm on the
	// Mac, review 12-12); a registry spec: the installed version.
	if deps["acmemcp-qiao"] != "file:./.qiao-imported/acmemcp-qiao-1.0.0" || deps["@scope/tool"] != "3.1.4" {
		t.Fatalf("specs: %v", deps)
	}
	if got := readTestFile(t, filepath.Join(team, "profiles", "web", ".qiao-imported", "acmemcp-qiao-1.0.0", "dist", "index.js")); got != "x" {
		t.Fatalf("copy: %q", got)
	}
	// Disabled in the team (declared, not selected): left disabled. Files missing: not added.
	if slices.Contains(bundles, "off-plugin") || slices.Contains(bundles, "gone-plugin") || deps["gone-plugin"] != nil {
		t.Fatalf("unexpected selection: deps=%v bundles=%v", deps, bundles)
	}
	if doc["pnpm"] == nil || doc["dsh"].(map[string]any)["profile"].(map[string]any)["keep"] == nil {
		t.Fatalf("other manifest fields lost: %v", doc)
	}
	var result teamImportResult
	if err := json.Unmarshal([]byte(readTestFile(t, filepath.Join(team, teamImportResultName))), &result); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(result.ProfilesMerged, []string{"acmemcp-qiao", "@scope/tool"}) {
		t.Fatalf("result: %v", result.ProfilesMerged)
	}
	// The next start does not redo it.
	repairImportedProfiles(team, time.Now())
	_, again, _ := profileOf(t, team)
	if len(again) != len(bundles) {
		t.Fatalf("repair ran again: %v", again)
	}
}

// A team imported by an older Qiao: qiao-import.json without profilesMerged.
func TestRepairImportedProfilesOnce(t *testing.T) {
	root := filepath.Join(t.TempDir(), "workspaces")
	personal := filepath.Join(root, "org_home")
	team := filepath.Join(root, "org_team")
	writeTestFile(t, filepath.Join(personal, "profiles", "web", "package.json"), personalProfileManifest)
	writeTestFile(t, filepath.Join(team, "profiles", "web", "package.json"), teamProfileManifest)
	writeTestFile(t, filepath.Join(team, "profiles", "web", "node_modules", "acmemcp-qiao", "package.json"), `{"version":"1.0.0"}`)
	writeTestFile(t, filepath.Join(team, teamImportResultName), `{"at":"2026-11-21T09:15:36Z","sourceOrgId":"org_home","botMode":"replace","copied":9}`)

	repairImportedProfiles(team, time.Now())
	deps, bundles, _ := profileOf(t, team)
	if !slices.Contains(bundles, "acmemcp-qiao") || deps["acmemcp-qiao"] == nil {
		t.Fatalf("not repaired: %v %v", deps, bundles)
	}
	var doc map[string]any
	if err := json.Unmarshal([]byte(readTestFile(t, filepath.Join(team, teamImportResultName))), &doc); err != nil {
		t.Fatal(err)
	}
	if doc["profilesMerged"] == nil || doc["copied"] == nil {
		t.Fatalf("result file: %v", doc)
	}

	// The user removes the plugin from the team later: a restart does not bring it back.
	writeTestFile(t, filepath.Join(team, "profiles", "web", "package.json"), teamProfileManifest)
	repairImportedProfiles(team, time.Now())
	if _, bundles, _ := profileOf(t, team); slices.Contains(bundles, "acmemcp-qiao") {
		t.Fatalf("repair ran twice: %v", bundles)
	}
}

func TestRepairImportedProfilesWithoutImportDoesNothing(t *testing.T) {
	team := filepath.Join(t.TempDir(), "workspaces", "org_team")
	writeTestFile(t, filepath.Join(team, "profiles", "web", "package.json"), teamProfileManifest)
	repairImportedProfiles(team, time.Now())
	if got := readTestFile(t, filepath.Join(team, "profiles", "web", "package.json")); got != teamProfileManifest {
		t.Fatalf("changed: %s", got)
	}
}

// A team profile with no bundles list: only the dependency goes in, so the
// official bundles dsh picks by default stay on (review 12-12).
func TestMergeProfilePluginsWithoutBundles(t *testing.T) {
	dir := t.TempDir()
	src, dst := filepath.Join(dir, "p"), filepath.Join(dir, "t")
	writeTestFile(t, filepath.Join(src, "package.json"), personalProfileManifest)
	writeTestFile(t, filepath.Join(dst, "package.json"), `{"name":"dsh-profile-web","dependencies":{}}`)
	writeTestFile(t, filepath.Join(dst, "node_modules", "acmemcp-qiao", "package.json"), `{"version":"1.0.0"}`)
	added, err := mergeProfilePlugins(src, dst)
	if err != nil || !slices.Equal(added, []string{"acmemcp-qiao"}) {
		t.Fatalf("added=%v err=%v", added, err)
	}
	var doc map[string]any
	if err := json.Unmarshal([]byte(readTestFile(t, filepath.Join(dst, "package.json"))), &doc); err != nil {
		t.Fatal(err)
	}
	if doc["dsh"] != nil || doc["dependencies"].(map[string]any)["acmemcp-qiao"] == nil {
		t.Fatalf("manifest: %v", doc)
	}
}

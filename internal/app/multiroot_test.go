package app

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestDropMultiRootBundleCleansTheProfile(t *testing.T) {
	home := t.TempDir()
	manifest := webProfileManifestPath(home)
	writeMultiRootFixture(t, manifest, `{
		"name":"dsh-profile-web", "revision":9007199254740993,
		"dependencies":{"`+multiRootBundle+`":"0.1.24","custom-plugin":"1.2.3"},
		"dsh":{"other":"preserve","profile":{"option":true,"bundles":["@deepseek-ai/dsh-base","@deepseek-ai/dsh-web-app","`+multiRootBundle+`","custom-plugin"]}}
	}`)
	plugin := filepath.Join(webProfileDir(home), multiRootPackageDir)
	writeMultiRootFixture(t, filepath.Join(plugin, "package.json"), `{"name":"`+multiRootBundle+`"}`)
	data := filepath.Join(home, "storages", "multi_root_workspace.json")
	writeMultiRootFixture(t, data, `{"tables":{"roots":{}}}`)
	writeMultiRootFixture(t, webProfilePatchPath(home), "- id: multi-root-fs\n  disabled: true\n")

	if err := dropMultiRootBundle(home); err != nil {
		t.Fatal(err)
	}
	got := readMultiRootFixture(t, manifest)
	var parsed struct {
		Dependencies map[string]string
		DSH          struct{ Profile struct{ Bundles []string } }
	}
	if err := json.Unmarshal(got, &parsed); err != nil {
		t.Fatal(err)
	}
	if want := []string{"@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "custom-plugin"}; !slices.Equal(parsed.DSH.Profile.Bundles, want) {
		t.Fatalf("bundles = %v, want %v", parsed.DSH.Profile.Bundles, want)
	}
	if _, ok := parsed.Dependencies[multiRootBundle]; ok || parsed.Dependencies["custom-plugin"] != "1.2.3" {
		t.Fatalf("dependencies = %v", parsed.Dependencies)
	}
	for _, field := range []string{`"revision": 9007199254740993`, `"other": "preserve"`, `"option": true`} {
		if !bytes.Contains(got, []byte(field)) {
			t.Fatalf("lost %s: %s", field, got)
		}
	}
	if _, err := os.Stat(plugin); !os.IsNotExist(err) {
		t.Fatalf("plugin package still there: %v", err)
	}
	if _, err := os.Stat(data); err != nil {
		t.Fatalf("the plugin's data file (read once by dsh-qiao-workspaces) must stay: %v", err)
	}
	if got := string(readMultiRootFixture(t, webProfilePatchPath(home))); got != "- id: multi-root-fs\n  disabled: true\n" {
		t.Fatalf("user patch changed: %q", got)
	}

	if err := dropMultiRootBundle(home); err != nil {
		t.Fatal(err)
	}
	if again := readMultiRootFixture(t, manifest); !bytes.Equal(again, got) {
		t.Fatalf("second run rewrote the manifest: %s", again)
	}
	if leftovers, _ := filepath.Glob(filepath.Join(webProfileDir(home), ".qiao-multi-root-*")); len(leftovers) != 0 {
		t.Fatalf("leftovers: %v", leftovers)
	}
}

func TestDropMultiRootBundleLeavesOtherProfilesAlone(t *testing.T) {
	t.Run("no profile yet", func(t *testing.T) {
		home := t.TempDir()
		if err := dropMultiRootBundle(home); err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(webProfileDir(home)); !os.IsNotExist(err) {
			t.Fatalf("created a profile: %v", err)
		}
	})
	for _, tt := range []struct {
		name, manifest string
		wantErr        bool
	}{
		{"without the plugin", `{"dsh":{"profile":{"bundles":["@deepseek-ai/dsh-web-app"]}}}`, false},
		{"broken JSON", `{"dsh":`, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			home := t.TempDir()
			manifest := webProfileManifestPath(home)
			writeMultiRootFixture(t, manifest, tt.manifest)
			if err := dropMultiRootBundle(home); (err != nil) != tt.wantErr {
				t.Fatalf("error = %v, want error %v", err, tt.wantErr)
			}
			if got := string(readMultiRootFixture(t, manifest)); got != tt.manifest {
				t.Fatalf("modified the manifest: %s", got)
			}
		})
	}
}

func writeMultiRootFixture(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func readMultiRootFixture(t *testing.T, path string) []byte {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

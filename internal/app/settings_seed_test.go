package app

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func readSeedPatch(t *testing.T, home string) string {
	t.Helper()
	b, err := os.ReadFile(webProfilePatchPath(home))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestSeedProfileDefaultsWritesOnceIntoProfilePatch(t *testing.T) {
	home := t.TempDir()
	if err := seedProfileDefaults(home); err != nil {
		t.Fatal(err)
	}
	got := readSeedPatch(t, home)
	want := "- id: ui-conversation\n  config:\n    busyEnter: steer\n- id: ui-chat\n  config:\n    foldedReplies: final\n"
	if got != want {
		t.Fatalf("patch = %q, want %q", got, want)
	}
	// The user then changes a setting: dsh rewrites the row. A later launch
	// must not seed again, even if dsh dropped the row altogether.
	if err := os.WriteFile(webProfilePatchPath(home), []byte("- id: ui-conversation\n  config:\n    busyEnter: queue\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := seedProfileDefaults(home); err != nil {
		t.Fatal(err)
	}
	if got := readSeedPatch(t, home); got != "- id: ui-conversation\n  config:\n    busyEnter: queue\n" {
		t.Fatalf("second launch changed the patch: %q", got)
	}
}

func TestSeedProfileDefaultsAddsKeyToRowsTheUserHas(t *testing.T) {
	home := t.TempDir()
	if err := os.MkdirAll(webProfileDir(home), 0o755); err != nil {
		t.Fatal(err)
	}
	// As dsh writes it (id, name, config), plus a comment and an insert row
	// whose nested id must not count as a ui-conversation row.
	before := "# settings\n- id: ui-chat\n  name: \"@deepseek-ai/dsh-client-ui-chat\"\n  config:\n    transcriptView: detailed\n    performanceUsage: detailed\n- id: agent-default-model\n  config:\n    model: x\n- insert:\n    - id: ui-conversation\n      name: x\n"
	if err := os.WriteFile(webProfilePatchPath(home), []byte(before), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := seedProfileDefaults(home); err != nil {
		t.Fatal(err)
	}
	want := "# settings\n- id: ui-chat\n  name: \"@deepseek-ai/dsh-client-ui-chat\"\n  config:\n    foldedReplies: final\n    transcriptView: detailed\n    performanceUsage: detailed\n- id: agent-default-model\n  config:\n    model: x\n- insert:\n    - id: ui-conversation\n      name: x\n- id: ui-conversation\n  config:\n    busyEnter: steer\n"
	if got := readSeedPatch(t, home); got != want {
		t.Fatalf("patch =\n%s\nwant\n%s", got, want)
	}
	marker, err := os.ReadFile(profileDefaultsMarker(home))
	if err != nil {
		t.Fatal(err)
	}
	if string(marker) != "ui-conversation.busyEnter\nui-chat.foldedReplies\n" {
		t.Fatalf("marker = %q", marker)
	}
}

func TestAddRowConfigKey(t *testing.T) {
	for _, c := range []struct{ name, in, want string }{
		{"key already set: the user's value wins",
			"- id: ui-chat\n  config:\n    foldedReplies: all\n",
			"- id: ui-chat\n  config:\n    foldedReplies: all\n"},
		{"row without config",
			"- id: ui-chat\n  name: x\n- id: other\n",
			"- id: ui-chat\n  name: x\n  config:\n    foldedReplies: final\n- id: other\n"},
		{"id not on the dash line",
			"- name: x\n  id: ui-chat\n  config:\n    a: 1\n",
			"- name: x\n  id: ui-chat\n  config:\n    foldedReplies: final\n    a: 1\n"},
		{"flow-style config left alone",
			"- id: ui-chat\n  config: {a: 1}\n",
			"- id: ui-chat\n  config: {a: 1}\n"},
		{"config holding a list left alone",
			"- id: ui-chat\n  config:\n    - a\n",
			"- id: ui-chat\n  config:\n    - a\n"},
		{"CRLF file with a blank line inside the row",
			"- id: ui-chat\r\n  note: x\r\n\r\n  config:\r\n    a: 1\r\n",
			"- id: ui-chat\r\n  note: x\r\n\r\n  config:\r\n    foldedReplies: final\n    a: 1\r\n"},
		{"nested key with the same name is not the row's",
			"- id: ui-chat\n  config:\n    x:\n      foldedReplies: all\n",
			"- id: ui-chat\n  config:\n    foldedReplies: final\n    x:\n      foldedReplies: all\n"},
	} {
		if got := addRowConfigKey(c.in, "ui-chat", "foldedReplies", "final"); got != c.want {
			t.Errorf("%s:\ngot  %q\nwant %q", c.name, got, c.want)
		}
	}
}

func TestSeedProfileDefaultsReplacesEmptyListPlaceholder(t *testing.T) {
	home := t.TempDir()
	if err := os.MkdirAll(webProfileDir(home), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(webProfilePatchPath(home), []byte("[]\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := seedProfileDefaults(home); err != nil {
		t.Fatal(err)
	}
	got := readSeedPatch(t, home)
	if strings.Contains(stripYAMLComments(got), "[]") || !strings.Contains(got, "- id: ui-chat\n") {
		t.Fatalf("patch = %q", got)
	}
}

func TestSeedProfileDefaultsNotInLaunchOverlay(t *testing.T) {
	// A row in the --patch overlay can't be changed from Settings (dsh's
	// config editor refuses it), so seeded settings must stay out of it.
	b, err := os.ReadFile(filepath.Join(".", "qiao.patch.yml"))
	if err != nil {
		t.Fatal(err)
	}
	core := stripYAMLComments(string(b))
	for _, d := range profileDefaults {
		if patchHasRow(core, d.Row) {
			t.Errorf("qiao.patch.yml has a %s row; seed it in settings_seed.go instead", d.Row)
		}
	}
}

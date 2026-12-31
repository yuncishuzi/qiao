package app

import (
	"os"
	"strings"
	"testing"
)

func TestWithComputerUseDefault(t *testing.T) {
	cases := []struct {
		name, in, want string
		changed        bool
	}{
		{"no row: appended", "- id: ui-theme\n  config:\n    preference: dark\n", "- id: ui-theme\n  config:\n    preference: dark\n" + cuaDefaultBlock(false), true},
		{"the user turned it off: kept", "- id: ui-cua\n  name: \"@deepseek-ai/dsh-cua\"\n  config:\n    enabled: false\n", "", false},
		{"already on: kept", "- id: ui-cua\n  config:\n    blockSystemInput: false\n    enabled: true\n- id: x\n", "", false},
		{"row without enabled: added to its config", "- id: ui-cua\n  name: n\n  config:\n    blockSystemInput: false\n- id: x\n  config:\n    enabled: false\n",
			"- id: ui-cua\n  name: n\n  config:\n    enabled: true\n    blockSystemInput: false\n- id: x\n  config:\n    enabled: false\n", true},
		{"row without config: config made", "- id: ui-cua\n  name: n\n- id: x\n", "- id: ui-cua\n  name: n\n  config:\n    enabled: true\n- id: x\n", true},
		{"another row's enabled does not count", "- id: x\n  config:\n    enabled: false\n- id: ui-cua\n  name: n\n", "- id: x\n  config:\n    enabled: false\n- id: ui-cua\n  name: n\n  config:\n    enabled: true\n", true},
		{"inline config: left alone", "- id: ui-cua\n  config: {blockSystemInput: false}\n", "", false},
	}
	for _, c := range cases {
		got, changed := withComputerUseDefault(c.in, false)
		if changed != c.changed {
			t.Fatalf("%s: changed %v", c.name, changed)
		}
		want := c.want
		if !c.changed {
			want = c.in
		}
		if got != want {
			t.Fatalf("%s:\n%s\nwant\n%s", c.name, got, want)
		}
	}
}

func TestDefaultComputerUseOnFile(t *testing.T) {
	home := t.TempDir()
	// No profile yet: nothing written.
	if err := defaultComputerUseOn(home); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(webProfilePatchPath(home)); !os.IsNotExist(err) {
		t.Fatal("wrote a patch before dsh made the profile")
	}
	if err := os.MkdirAll(webProfileDir(home), 0o755); err != nil {
		t.Fatal(err)
	}
	path := webProfilePatchPath(home)
	if err := os.WriteFile(path, []byte("# Your patch layer\n[]\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := defaultComputerUseOn(home); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(path)
	if !strings.Contains(string(b), "# []") || !strings.HasSuffix(string(b), cuaDefaultBlock(desktopToolsOn)) {
		t.Fatalf("empty list: %q", b)
	}
	// The user turns it off in 扩展 → 插件 (dsh writes enabled: false): the next launch keeps it off.
	off := strings.Replace(string(b), "enabled: true", "enabled: false", 1)
	_ = os.WriteFile(path, []byte(off), 0o644)
	if err := defaultComputerUseOn(home); err != nil {
		t.Fatal(err)
	}
	if b2, _ := os.ReadFile(path); string(b2) != off {
		t.Fatalf("overrode the user's choice: %q", b2)
	}
}

// 12-25: real mouse input is off in dsh by default; a computer where nobody had
// turned it on rejected every real click.
func TestWithComputerUseDefaultSystemInput(t *testing.T) {
	cases := []struct {
		name, in, want string
		changed        bool
	}{
		{"no row: both written", "", "- id: ui-cua\n  name: \"@deepseek-ai/dsh-cua\"\n  config:\n    enabled: true\n    blockSystemInput: false\n", true},
		{"a row an earlier build wrote: only the missing key", "- id: ui-cua\n  name: n\n  config:\n    enabled: true\n- id: x\n",
			"- id: ui-cua\n  name: n\n  config:\n    blockSystemInput: false\n    enabled: true\n- id: x\n", true},
		{"computer use off stays off", "- id: ui-cua\n  config:\n    enabled: false\n", "- id: ui-cua\n  config:\n    blockSystemInput: false\n    enabled: false\n", true},
		{"the user blocked real input: kept", "- id: ui-cua\n  config:\n    enabled: true\n    blockSystemInput: true\n", "", false},
		{"both set: kept", "- id: ui-cua\n  config:\n    blockSystemInput: false\n    enabled: true\n", "", false},
		{"no config: config made", "- id: ui-cua\n  name: n\n", "- id: ui-cua\n  name: n\n  config:\n    enabled: true\n    blockSystemInput: false\n", true},
	}
	for _, c := range cases {
		got, changed := withComputerUseDefault(c.in, true)
		want := c.want
		if !c.changed {
			want = c.in
		}
		if changed != c.changed || got != want {
			t.Fatalf("%s: changed %v\n%s\nwant\n%s", c.name, changed, got, want)
		}
		if again, changed := withComputerUseDefault(got, true); changed || again != got {
			t.Fatalf("%s: the next launch wrote again:\n%s", c.name, again)
		}
	}
}

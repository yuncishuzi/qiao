package app

import (
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
)

// The release embed list (plugins_embed_production.go) is every plugin
// directory except the dev-only ones.
func TestProductionEmbedListsEveryPlugin(t *testing.T) {
	src, err := os.ReadFile("plugins_embed_production.go")
	if err != nil {
		t.Fatal(err)
	}
	var listed []string
	for _, m := range regexp.MustCompile(`(?m)^//go:embed all:plugins/(\S+)$`).FindAllStringSubmatch(string(src), -1) {
		listed = append(listed, m[1])
	}
	entries, err := os.ReadDir("plugins")
	if err != nil {
		t.Fatal(err)
	}
	var want []string
	for _, e := range entries {
		if e.IsDir() && !slices.Contains(devPluginNames, e.Name()) {
			want = append(want, e.Name())
		}
	}
	slices.Sort(listed)
	if !slices.Equal(listed, want) {
		t.Fatalf("plugins_embed_production.go lists %v, plugins/ minus dev plugins is %v", listed, want)
	}
	for _, name := range devPluginNames {
		if !slices.Contains(entriesNames(entries), name) {
			t.Fatalf("dev plugin %s is gone from plugins/: update devPluginNames", name)
		}
	}
}

func entriesNames(entries []os.DirEntry) []string {
	var out []string
	for _, e := range entries {
		out = append(out, e.Name())
	}
	return out
}

// A release patch names no dev plugin and keeps every other row.
func TestWithoutDevRows(t *testing.T) {
	patch := string(launchPatch)
	got := withoutDevRows(patch)
	for _, name := range devPluginNames {
		if !strings.Contains(patch, name) {
			t.Fatalf("patch no longer mentions %s: update devPluginNames / this test", name)
		}
		if strings.Contains(got, pluginsDirToken+"/"+name+"/") {
			t.Fatalf("release patch still loads %s", name)
		}
	}
	ids := regexp.MustCompile(`(?m)^\s+- id: (\S+)`)
	before, after := ids.FindAllStringSubmatch(patch, -1), ids.FindAllStringSubmatch(got, -1)
	if len(before)-len(after) != len(devPluginNames) {
		t.Fatalf("rows before %d, after %d: want exactly the %d dev rows dropped", len(before), len(after), len(devPluginNames))
	}
	for _, m := range after {
		if m[1] == "qiao-devchat" || m[1] == "qiao-devmenu" {
			t.Fatalf("row %s kept", m[1])
		}
	}
	if withoutDevRows(got) != got {
		t.Fatal("withoutDevRows is not idempotent")
	}
}

// The plugins hash leaves the dev plugins out, so a manifest recorded from the
// working tree (or a dev build) fits a release build that does not embed them.
func TestPluginsTreeHashSkipsDevPlugins(t *testing.T) {
	base := fstest.MapFS{"dsh-qiao-bot/client.js": {Data: []byte("x")}}
	with := fstest.MapFS{"dsh-qiao-bot/client.js": {Data: []byte("x")}}
	for _, name := range devPluginNames {
		with[name+"/index.js"] = &fstest.MapFile{Data: []byte("dev")}
	}
	a, err := pluginsTreeHash(base)
	if err != nil {
		t.Fatal(err)
	}
	b, err := pluginsTreeHash(with)
	if err != nil {
		t.Fatal(err)
	}
	if a != b {
		t.Fatal("dev plugins changed the plugins hash")
	}
	with["dsh-qiao-bot/client.js"] = &fstest.MapFile{Data: []byte("y")}
	if c, _ := pluginsTreeHash(with); c == a {
		t.Fatal("a real plugin change did not change the hash")
	}
}

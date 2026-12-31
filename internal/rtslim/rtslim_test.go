package rtslim

import (
	"archive/zip"
	"bytes"
	"io"
	"sort"
	"strings"
	"testing"
)

type entry struct {
	name, body string
	mode       uint32 // 0: 0644 file; set for dirs/exec/symlink
}

func buildZip(t *testing.T, entries []entry) *zip.Reader {
	t.Helper()
	var buf bytes.Buffer
	w := zip.NewWriter(&buf)
	for _, e := range entries {
		hdr := &zip.FileHeader{Name: e.name, Method: zip.Deflate}
		switch {
		case strings.HasSuffix(e.name, "/"):
			hdr.SetMode(0o755 | 1<<31) // fs.ModeDir
		case e.mode != 0:
			hdr.ExternalAttrs = e.mode << 16
			hdr.CreatorVersion = 3 << 8
		default:
			hdr.SetMode(0o644)
		}
		fw, err := w.CreateHeader(hdr)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(fw, e.body); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	r, err := zip.NewReader(bytes.NewReader(buf.Bytes()), int64(buf.Len()))
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func zodCopy(at string) []entry {
	return []entry{
		{name: at + "/"},
		{name: at + "/package.json", body: `{"name":"zod","version":"4.6.6"}`},
		{name: at + "/index.js", body: "export const z = 1;\n"},
		{name: at + "/index.cjs", body: "exports.z = 1;\n"},
		{name: at + "/src/index.ts", body: "export const z: number = 1;\n"},
		{name: at + "/v4/locales/en.js", body: "export default {};\n"},
	}
}

func slimOf(t *testing.T, entries []entry) (Stats, map[string]string, []Link) {
	t.Helper()
	var out bytes.Buffer
	st, err := Slim(buildZip(t, entries), &out)
	if err != nil {
		t.Fatal(err)
	}
	r, err := zip.NewReader(bytes.NewReader(out.Bytes()), int64(out.Len()))
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	var links []Link
	for _, f := range r.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(rc)
		rc.Close()
		got[f.Name] = string(b)
		if f.Name == ManifestName {
			if links, err = ParseManifest(b); err != nil {
				t.Fatal(err)
			}
		}
	}
	return st, got, links
}

func runtimeBase() []entry {
	return []entry{
		{name: "node", body: "bin", mode: 0o100755},
		{name: "VERSION", body: "0.2.2\n"},
		{name: "node_modules/"},
		{name: "node_modules/@deepseek-ai/dsh/package.json", body: `{"name":"@deepseek-ai/dsh","version":"0.2.2","dependencies":{"zod":"4"}}`},
		{name: "node_modules/@deepseek-ai/dsh/lib/bin.js", body: "import 'zod';\n"},
	}
}

func TestSlimLinksIdenticalCopies(t *testing.T) {
	es := runtimeBase()
	es = append(es, zodCopy("node_modules/@deepseek-ai/dsh-b/node_modules/zod")...)
	es = append(es, zodCopy("node_modules/@deepseek-ai/dsh-a/node_modules/zod")...)
	es = append(es, zodCopy("node_modules/@deepseek-ai/dsh-llm/node_modules/zod")...)
	st, got, links := slimOf(t, es)
	want := []Link{
		{Link: "node_modules/@deepseek-ai/dsh-b/node_modules/zod", Target: "node_modules/@deepseek-ai/dsh-a/node_modules/zod"},
		{Link: "node_modules/@deepseek-ai/dsh-llm/node_modules/zod", Target: "node_modules/@deepseek-ai/dsh-a/node_modules/zod"},
	}
	if len(links) != 2 || links[0] != want[0] || links[1] != want[1] {
		t.Fatalf("links = %+v", links)
	}
	for name := range got {
		if strings.HasPrefix(name, "node_modules/@deepseek-ai/dsh-b/") || strings.HasPrefix(name, "node_modules/@deepseek-ai/dsh-llm/") {
			t.Fatalf("%s of a linked copy is still in the zip", name)
		}
	}
	for _, keep := range []string{"node", "VERSION", "node_modules/@deepseek-ai/dsh-a/node_modules/zod/index.js", "node_modules/@deepseek-ai/dsh-a/node_modules/zod/v4/locales/en.js", "node_modules/@deepseek-ai/dsh/lib/bin.js"} {
		if _, ok := got[keep]; !ok {
			t.Fatalf("%s dropped", keep)
		}
	}
	if _, ok := got["node_modules/@deepseek-ai/dsh-a/node_modules/zod/src/index.ts"]; ok {
		t.Fatal("TypeScript source kept")
	}
	if st.Links != 2 || st.Deduped != 2*5 || st.Pruned != 1 {
		t.Fatalf("stats %+v", st)
	}
	// The kept copy's emptied src/ goes; the original root directory stays.
	if _, ok := got["node_modules/@deepseek-ai/dsh-a/node_modules/zod/src/"]; ok {
		t.Fatal("emptied directory kept")
	}
	if _, ok := got["node_modules/"]; !ok {
		t.Fatal("node_modules/ entry dropped")
	}
}

func TestSlimKeepsCopiesThatDifferOrHaveDependencies(t *testing.T) {
	es := runtimeBase()
	es = append(es, zodCopy("node_modules/a/node_modules/zod")...)
	other := zodCopy("node_modules/b/node_modules/zod")
	other[2].body = "export const z = 2;\n"
	es = append(es, other...)
	// Same package@version, same bytes, but with dependencies: what it
	// imports may resolve differently from each copy.
	for _, at := range []string{"node_modules/a/node_modules/debug", "node_modules/b/node_modules/debug"} {
		es = append(es,
			entry{name: at + "/package.json", body: `{"name":"debug","version":"4.4.3","dependencies":{"ms":"2"}}`},
			entry{name: at + "/index.js", body: "require('ms')\n"})
	}
	// A copy with a symlink inside.
	for _, at := range []string{"node_modules/a/node_modules/lnk", "node_modules/b/node_modules/lnk"} {
		es = append(es,
			entry{name: at + "/package.json", body: `{"name":"lnk","version":"1.0.0"}`},
			entry{name: at + "/bin", body: "../x.js", mode: 0o120777})
	}
	// Copies with a node_modules of their own.
	for _, at := range []string{"node_modules/a/node_modules/outer", "node_modules/b/node_modules/outer"} {
		es = append(es,
			entry{name: at + "/package.json", body: `{"name":"outer","version":"1.0.0"}`},
			entry{name: at + "/node_modules/inner/package.json", body: `{"name":"inner","version":"1.0.0"}`},
			entry{name: at + "/node_modules/inner/i.js", body: "1\n"})
	}
	st, _, links := slimOf(t, es)
	if len(links) != 0 || st.Links != 0 {
		t.Fatalf("links = %+v", links)
	}
}

func TestDroppable(t *testing.T) {
	for name, want := range map[string]bool{
		"node_modules/zod/src/index.ts":                                     true,
		"node_modules/zod/index.d.ts":                                       true,
		"node_modules/zod/index.d.cts":                                      true,
		"node_modules/@deepseek-ai/dsh-client-ui-chat/src/client/Chat.tsx":  true,
		"node_modules/openai/src/x.mts":                                     true,
		"node_modules/x/lib/index.js.map":                                   true,
		"node_modules/x/README.md":                                          true,
		"node_modules/x/docs/guide.markdown":                                true,
		"node_modules/@deepseek-ai/dsh/docs/user/guide.md":                  false,
		"node_modules/@deepseek-ai/dsh-skill-office/assets/office/SKILL.md": false,
		"node_modules/x/SKILL.md":                                           false,
		"node_modules/@deepseek-ai/dsh-skill-x/assets/scripts/run.ts":       false,
		"node_modules/x/lib/index.js":                                       false,
		"node_modules/x/lib/index.cjs":                                      false,
		"node_modules/x/lib/data.json":                                      false,
		"node_modules/x/lib/routes.map.json":                                false,
		"node_modules/x/.ts":                                                false,
		"VERSION":                                                           false,
		"node.exe":                                                          false,
		"README.md":                                                         false,
	} {
		if got := Droppable(name, false); got != want {
			t.Errorf("Droppable(%q) = %v, want %v", name, got, want)
		}
	}
}

func TestParseManifestRefusesBadLinks(t *testing.T) {
	ok := `{"format":1,"links":[{"link":"node_modules/a/node_modules/zod","target":"node_modules/b/node_modules/zod"}]}`
	if links, err := ParseManifest([]byte(ok)); err != nil || len(links) != 1 {
		t.Fatalf("good manifest: %v %v", links, err)
	}
	for name, bad := range map[string]string{
		"json":        `{"format":1,"links":[`,
		"format":      `{"format":2,"links":[]}`,
		"dotdot":      `{"format":1,"links":[{"link":"node_modules/a/node_modules/zod","target":"node_modules/../../etc/zod"}]}`,
		"absolute":    `{"format":1,"links":[{"link":"/node_modules/zod","target":"node_modules/b/node_modules/zod"}]}`,
		"backslash":   `{"format":1,"links":[{"link":"node_modules\\a\\node_modules\\zod","target":"node_modules/b/node_modules/zod"}]}`,
		"drive":       `{"format":1,"links":[{"link":"C:/node_modules/zod","target":"node_modules/b/node_modules/zod"}]}`,
		"not package": `{"format":1,"links":[{"link":"node_modules/a/lib","target":"node_modules/b/lib"}]}`,
		"other name":  `{"format":1,"links":[{"link":"node_modules/a/node_modules/zod","target":"node_modules/b/node_modules/ms"}]}`,
		"self":        `{"format":1,"links":[{"link":"node_modules/zod","target":"node_modules/zod"}]}`,
		"overlap":     `{"format":1,"links":[{"link":"node_modules/zod/node_modules/zod","target":"node_modules/zod"}]}`,
		"twice":       `{"format":1,"links":[{"link":"node_modules/a/node_modules/zod","target":"node_modules/b/node_modules/zod"},{"link":"node_modules/a/node_modules/zod","target":"node_modules/c/node_modules/zod"}]}`,
		"chain":       `{"format":1,"links":[{"link":"node_modules/a/node_modules/zod","target":"node_modules/b/node_modules/zod"},{"link":"node_modules/b/node_modules/zod","target":"node_modules/c/node_modules/zod"}]}`,
		"link in tgt": `{"format":1,"links":[{"link":"node_modules/a/node_modules/x/node_modules/zod","target":"node_modules/b/node_modules/zod"},{"link":"node_modules/c/node_modules/x","target":"node_modules/a/node_modules/x"}]}`,
		"empty":       `{"format":1,"links":[{"link":"","target":"node_modules/b/node_modules/zod"}]}`,
		"outside nm":  `{"format":1,"links":[{"link":"lib/zod","target":"node_modules/zod"}]}`,
	} {
		if _, err := ParseManifest([]byte(bad)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestCheckAgainst(t *testing.T) {
	links := []Link{{Link: "node_modules/a/node_modules/zod", Target: "node_modules/b/node_modules/zod"}}
	names := map[string]bool{"node_modules": true, "node_modules/b/node_modules/zod/package.json": true, "node_modules/a": true}
	if err := CheckAgainst(links, names); err != nil {
		t.Fatal(err)
	}
	names["node_modules/a/node_modules/zod/index.js"] = true
	if err := CheckAgainst(links, names); err == nil {
		t.Fatal("a file at a link was accepted")
	}
	delete(names, "node_modules/a/node_modules/zod/index.js")
	delete(names, "node_modules/b/node_modules/zod/package.json")
	if err := CheckAgainst(links, names); err == nil {
		t.Fatal("a missing target was accepted")
	}
}

func TestResolve(t *testing.T) {
	links := []Link{{Link: "node_modules/a/node_modules/zod", Target: "node_modules/b/node_modules/zod"}}
	for in, want := range map[string]string{
		"node_modules/a/node_modules/zod":         "node_modules/b/node_modules/zod",
		"node_modules/a/node_modules/zod/v4/x.js": "node_modules/b/node_modules/zod/v4/x.js",
		"node_modules/a/node_modules/zodiac/x.js": "node_modules/a/node_modules/zodiac/x.js",
		"node_modules/a/lib/index.js":             "node_modules/a/lib/index.js",
	} {
		if got := Resolve(links, in); got != want {
			t.Errorf("Resolve(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSlimRefusesWrappedOrSlimZips(t *testing.T) {
	if _, err := Slim(buildZip(t, []entry{{name: "dsh/VERSION", body: "1\n"}}), io.Discard); err == nil {
		t.Fatal("a zip without VERSION at the root was slimmed")
	}
	es := append(runtimeBase(), entry{name: ManifestName, body: `{"format":1,"links":[]}`})
	if _, err := Slim(buildZip(t, es), io.Discard); err == nil {
		t.Fatal("a slim zip was slimmed again")
	}
}

func TestMarshalManifestSorted(t *testing.T) {
	b, err := MarshalManifest([]Link{
		{Link: "node_modules/c/node_modules/zod", Target: "node_modules/a/node_modules/zod"},
		{Link: "node_modules/b/node_modules/zod", Target: "node_modules/a/node_modules/zod"},
	})
	if err != nil {
		t.Fatal(err)
	}
	links, err := ParseManifest(b)
	if err != nil {
		t.Fatal(err)
	}
	if !sort.SliceIsSorted(links, func(i, j int) bool { return links[i].Link < links[j].Link }) {
		t.Fatalf("not sorted: %+v", links)
	}
}

func TestPluginPackagesKeepTheirMarkdown(t *testing.T) {
	es := runtimeBase()
	es = append(es,
		entry{name: "node_modules/dsh-plugin-x/package.json", body: `{"name":"dsh-plugin-x","version":"1.0.0","dsh":{"client":{}}}`},
		entry{name: "node_modules/dsh-plugin-x/README.md", body: "# x\n"},
		entry{name: "node_modules/loc-plugin/package.json", body: `{"name":"loc-plugin","version":"1.0.0"}`},
		entry{name: "node_modules/loc-plugin/locale/zh.json", body: `{"meta":{"detail":"docs/zh.md"}}`},
		entry{name: "node_modules/loc-plugin/docs/zh.md", body: "# 详情\n"},
		entry{name: "node_modules/plain/package.json", body: `{"name":"plain","version":"1.0.0"}`},
		entry{name: "node_modules/plain/README.md", body: "# plain\n"},
		entry{name: "node_modules/@deepseek-ai/dsh/README.md", body: "# dsh\n"},
	)
	_, got, _ := slimOf(t, es)
	for name, want := range map[string]bool{
		"node_modules/dsh-plugin-x/README.md":     true,
		"node_modules/loc-plugin/docs/zh.md":      true,
		"node_modules/@deepseek-ai/dsh/README.md": true,
		"node_modules/plain/README.md":            false,
	} {
		if _, ok := got[name]; ok != want {
			t.Errorf("%s kept=%v, want %v", name, ok, want)
		}
	}
}

func TestPackageRoot(t *testing.T) {
	for in, want := range map[string]string{
		"node_modules/zod/v4/x.js":                      "node_modules/zod",
		"node_modules/@s/p/lib/x.js":                    "node_modules/@s/p",
		"node_modules/a/node_modules/@s/p/package.json": "node_modules/a/node_modules/@s/p",
		"VERSION":        "",
		"node_modules/x": "",
	} {
		if got := PackageRoot(in); got != want {
			t.Errorf("PackageRoot(%q) = %q, want %q", in, got, want)
		}
	}
}

// The same full zip always gives the same slim zip, byte for byte: a
// republish leaves a published slim zip as it is.
func TestSlimIsDeterministic(t *testing.T) {
	es := runtimeBase()
	for _, at := range []string{"node_modules/c/node_modules/zod", "node_modules/a/node_modules/zod", "node_modules/b/node_modules/zod"} {
		es = append(es, zodCopy(at)...)
	}
	r := buildZip(t, es)
	var first []byte
	for i := 0; i < 5; i++ {
		var out bytes.Buffer
		if _, err := Slim(r, &out); err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			first = out.Bytes()
		} else if !bytes.Equal(first, out.Bytes()) {
			t.Fatalf("run %d gave other bytes", i)
		}
	}
}

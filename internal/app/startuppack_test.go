package app

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// usePackDirs turns the startup pack on for one test, with the config dir,
// runtime and pack under a temp directory whose name has a space and Chinese.
func usePackDirs(t *testing.T) (root string) {
	t.Helper()
	base := filepath.Join(t.TempDir(), "用户 名")
	if err := os.MkdirAll(base, 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", base)
	t.Setenv("APPDATA", base)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(base, "config"))
	root = filepath.Join(base, "运行 时", "dsh-runtime")
	t.Setenv("DSH_RUNTIME_DIR", root)
	old := startupPackEnabled
	startupPackEnabled = true
	t.Cleanup(func() { startupPackEnabled = old })
	return root
}

// packTestTree is a runtime with two nested copies of z, under a and b.
func packTestTree(t *testing.T, root string) {
	t.Helper()
	files := map[string]string{
		"VERSION": "9.9.9\n",
		"node":    "#!/bin/sh\n",
		"node_modules/@deepseek-ai/dsh/package.json":           `{"name":"@deepseek-ai/dsh","version":"9.9.9","type":"module"}`,
		"node_modules/@deepseek-ai/dsh/lib/bin.js":             "import './dep.js'\n",
		"node_modules/@deepseek-ai/dsh/lib/dep.js":             "export const v = 1\n",
		"node_modules/a/package.json":                          `{"name":"a"}`,
		"node_modules/a/index.js":                              "module.exports = require('z')\n",
		"node_modules/a/node_modules/z/package.json":           `{"name":"z","version":"4.6.6"}`,
		"node_modules/a/node_modules/z/index.js":               "module.exports = 'z'\n",
		"node_modules/b/package.json":                          `{"name":"b"}`,
		"node_modules/b/index.js":                              "require('z')\n",
		"node_modules/b/node_modules/z/package.json":           `{"name":"z","version":"4.6.6"}`,
		"node_modules/b/node_modules/z/index.js":               "module.exports = 'z'\n",
		"node_modules/b/node_modules/z/lib/中文 name.js":         "// lazily loaded\n",
		"node_modules/a/node_modules/z/lib/中文 name.js":         "// lazily loaded\n",
		"node_modules/@deepseek-ai/dsh/lib/platform-darwin.js": "",
	}
	for rel, body := range files {
		writeTestFile(t, filepath.Join(root, filepath.FromSlash(rel)), body)
	}
	if err := os.Remove(filepath.Join(root, "node_modules/@deepseek-ai/dsh/lib/platform-darwin.js")); err != nil {
		t.Fatal(err)
	}
}

// packTestManifest is what record.mjs would write for packTestTree, plus
// entries this tree does not have (a Mac-only file) and one resolve the tree
// would answer differently.
func packTestManifest(t *testing.T, plHash string) *startupManifest {
	t.Helper()
	m := map[string]any{
		"format":      1,
		"dshVersion":  "9.9.9",
		"pluginsHash": plHash,
		"paths": []string{
			"rt:node_modules/@deepseek-ai/dsh/lib/bin.js",             // 0
			"rt:node_modules/@deepseek-ai/dsh/lib/dep.js",             // 1
			"rt:node_modules/a/index.js",                              // 2
			"rt:node_modules/a/node_modules/z/index.js",               // 3
			"rt:node_modules/b/index.js",                              // 4
			"rt:node_modules/b/node_modules/z/index.js",               // 5
			"rt:node_modules/@deepseek-ai/dsh/lib/platform-darwin.js", // 6
			"pl:dsh-qiao-skills/index.js",                                 // 7
			"rt:node_modules/z/index.js",                              // 8: no top-level z here
		},
		"conds": []string{"node,import,module-sync,node-addons", "require,node,node-addons,module-sync"},
		// require() leaves the format of 2–5 open (null), as node records it.
		"files": [][]any{{0, "module"}, {1, "module"}, {2, nil}, {3, nil}, {4, nil}, {5, nil}, {6, "module"}, {7, "module"}},
		"resolves": [][]any{
			{0, "./dep.js", 0, 1, "module"},
			{2, "z", 1, 3, nil},
			{4, "z", 1, 5, nil},
			{0, "./platform-darwin.js", 0, 6, "module"},
			{4, "zz", 1, 3, nil}, // bare name that is not where the target is
		},
		"dedupe": [][]string{{"z@4.6.6", "rt:node_modules/a/node_modules/z", "rt:node_modules/b/node_modules/z"}},
	}
	b, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	pm, err := parseStartupManifest(b)
	if err != nil {
		t.Fatal(err)
	}
	return pm
}

func readPackBody(t *testing.T, pack []byte) (startupPackHeader, startupPackIndex, []byte) {
	t.Helper()
	p := filepath.Join(t.TempDir(), "p.pack")
	if err := os.WriteFile(p, pack, 0o644); err != nil {
		t.Fatal(err)
	}
	h, idx, data, err := readStartupPack(p)
	if err != nil {
		t.Fatal(err)
	}
	return h, *idx, data
}

func buildTestPack(t *testing.T, in startupPackInput) (startupPackHeader, startupPackIndex, []byte) {
	t.Helper()
	var buf bytes.Buffer
	if _, err := buildStartupPack(in, &buf); err != nil {
		t.Fatal(err)
	}
	return readPackBody(t, buf.Bytes())
}

func packTestInput(t *testing.T, root string, plHash string) startupPackInput {
	pl, err := pluginsPackSource()
	if err != nil {
		t.Fatal(err)
	}
	return startupPackInput{
		manifest: packTestManifest(t, plHash), manifestID: "m",
		rt: newDirPackSource(root), rtVersion: "9.9.9", rtStamp: runtimeStamp(root),
		pl: pl, plHash: embeddedPluginsHash(),
	}
}

func TestStartupPackDedupesIdenticalCopies(t *testing.T) {
	root := t.TempDir()
	packTestTree(t, root)
	_, idx, data := buildTestPack(t, packTestInput(t, root, embeddedPluginsHash()))

	if idx.D["rt:node_modules/b/node_modules/z"] != "rt:node_modules/a/node_modules/z" {
		t.Fatalf("dedupe = %v", idx.D)
	}
	if _, ok := idx.F["rt:node_modules/b/node_modules/z/index.js"]; ok {
		t.Fatal("the nested copy is packed too")
	}
	if got := idx.R["rt:node_modules/b/index.js\x00z\x00require,node,node-addons,module-sync"]; got[0] != "rt:node_modules/a/node_modules/z/index.js" {
		t.Fatalf("b's z resolves to %v", got)
	}
	e, ok := idx.F["rt:node_modules/@deepseek-ai/dsh/lib/dep.js"]
	if !ok {
		t.Fatal("dep.js not packed")
	}
	off, n := int(e[0].(float64)), int(e[1].(float64))
	if string(data[off:off+n]) != "export const v = 1\n" || e[2] != "module" {
		t.Fatalf("dep.js = %q (%v)", data[off:off+n], e[2])
	}
	// Not on this platform: neither packed nor resolved.
	if _, ok := idx.F["rt:node_modules/@deepseek-ai/dsh/lib/platform-darwin.js"]; ok {
		t.Fatal("missing file packed")
	}
	if _, ok := idx.R["rt:node_modules/@deepseek-ai/dsh/lib/bin.js\x00./platform-darwin.js\x00node,import,module-sync,node-addons"]; ok {
		t.Fatal("resolve to a missing file kept")
	}
	// A bare specifier the tree would answer elsewhere is dropped.
	if _, ok := idx.R["rt:node_modules/b/index.js\x00zz\x00require,node,node-addons,module-sync"]; ok {
		t.Fatal("resolve the lookup disagrees with was kept")
	}
	if _, ok := idx.F["pl:dsh-qiao-skills/index.js"]; !ok {
		t.Fatal("plugin file not packed from the embedded plugins")
	}
}

func TestStartupPackKeepsCopiesThatDiffer(t *testing.T) {
	root := t.TempDir()
	packTestTree(t, root)
	// Same size, other bytes.
	writeTestFile(t, filepath.Join(root, "node_modules/b/node_modules/z/index.js"), "module.exports = 'Z'\n")
	_, idx, _ := buildTestPack(t, packTestInput(t, root, embeddedPluginsHash()))
	if len(idx.D) != 0 {
		t.Fatalf("dedupe = %v", idx.D)
	}
	if got := idx.R["rt:node_modules/b/index.js\x00z\x00require,node,node-addons,module-sync"]; got[0] != "rt:node_modules/b/node_modules/z/index.js" {
		t.Fatalf("b's z resolves to %v", got)
	}
	if _, ok := idx.F["rt:node_modules/b/node_modules/z/index.js"]; !ok {
		t.Fatal("b's own z not packed")
	}

	// An extra file in one copy only also keeps them apart.
	packTestTree(t, root)
	writeTestFile(t, filepath.Join(root, "node_modules/b/node_modules/z/extra.js"), "")
	_, idx, _ = buildTestPack(t, packTestInput(t, root, embeddedPluginsHash()))
	if len(idx.D) != 0 {
		t.Fatalf("dedupe with an extra file = %v", idx.D)
	}
}

// Plugins changed since the manifest was recorded (a test branch): the plugin
// modules are still packed from the embedded plugins, each entry checked.
// 2026-12-01: such a first install got no plugin module at all.
func TestStartupPackChecksPluginsOfAnotherBuild(t *testing.T) {
	root := t.TempDir()
	packTestTree(t, root)
	in := packTestInput(t, root, "recorded-for-other-plugins")
	m := in.manifest
	add := func(p string) float64 {
		m.Paths = append(m.Paths, p)
		return float64(len(m.Paths) - 1)
	}
	kb := float64(7) // pl:dsh-qiao-skills/index.js, "module"
	scope := add("pl:dsh-qiao-skills/lib/manage.js")
	gone := add("pl:dsh-qiao-gone/index.js")
	m.Files = append(m.Files, []any{scope, "module"}, []any{gone, "module"})
	m.Resolves = append(m.Resolves,
		[]any{kb, "./lib/manage.js", float64(0), scope, "module"}, // still holds
		[]any{kb, "./lib/other.js", float64(0), scope, "module"},    // resolves elsewhere now
		[]any{kb, "#internal", float64(0), scope, "module"},         // not plain relative
		[]any{kb, "./gone.js", float64(0), gone, "module"},          // target gone
	)
	_, idx, _ := buildTestPack(t, in)
	for _, p := range []string{"pl:dsh-qiao-skills/index.js", "pl:dsh-qiao-skills/lib/manage.js", "rt:node_modules/@deepseek-ai/dsh/lib/dep.js"} {
		if _, ok := idx.F[p]; !ok {
			t.Fatalf("%s not packed", p)
		}
	}
	if _, ok := idx.F["pl:dsh-qiao-gone/index.js"]; ok {
		t.Fatal("a plugin file this build does not have was packed")
	}
	cond := m.Conds[0]
	if _, ok := idx.R["pl:dsh-qiao-skills/index.js\x00./lib/manage.js\x00"+cond]; !ok {
		t.Fatal("plain relative import between plugin modules dropped")
	}
	for _, spec := range []string{"./lib/other.js", "#internal", "./gone.js"} {
		if _, ok := idx.R["pl:dsh-qiao-skills/index.js\x00"+spec+"\x00"+cond]; ok {
			t.Fatalf("resolve %q kept", spec)
		}
	}
}

func TestPlLooseFileFormat(t *testing.T) {
	pl, err := pluginsPackSource()
	if err != nil {
		t.Fatal(err)
	}
	if !plLooseFile(pl, "dsh-qiao-skills/index.js", "module") {
		t.Fatal("type: module package's .js not module")
	}
	if plLooseFile(pl, "dsh-qiao-skills/index.js", "commonjs") {
		t.Fatal("format mismatch accepted")
	}
	if plLooseFile(pl, "dsh-qiao-skills/missing.js", "module") {
		t.Fatal("missing file accepted")
	}
}

// A pack from before (no builder revision) may lack the plugin modules
// though stamped for these plugins: not used, quick-rebuilt.
func TestStartupPackFromOlderBuilderRebuilt(t *testing.T) {
	root := usePackDirs(t)
	packTestTree(t, root)
	useTestManifest(t, "a")
	in := packTestInput(t, root, embeddedPluginsHash())
	in.manifest.PluginsHash = "recorded-for-other-plugins"
	in.manifestID = startupManifestHash()
	in.rtVersion = readRuntimeVersion(root)
	if _, err := writeStartupPack(in, nil); err != nil {
		t.Fatal(err)
	}
	// Strip the builder field, as an older client wrote the header.
	b, err := os.ReadFile(startupPackPath())
	if err != nil {
		t.Fatal(err)
	}
	n := int(binaryHeaderLen(b))
	var h map[string]any
	if err := json.Unmarshal(b[16:16+n], &h); err != nil {
		t.Fatal(err)
	}
	delete(h, "builder")
	delete(h, "plFiles")
	hb, _ := json.Marshal(h)
	out := append(append(append([]byte{}, b[:12]...), 0, 0, 0, 0), hb...)
	binary.LittleEndian.PutUint32(out[12:16], uint32(len(hb)))
	out = append(out, b[16+n:]...)
	if err := os.WriteFile(startupPackPath(), out, 0o644); err != nil {
		t.Fatal(err)
	}
	err = startupPackUsable(root)
	if err == nil {
		t.Fatal("pack from an older builder used")
	}
	if decideStartupPack(err, startupPackQuickRebuild(root)) != packBuildFirst {
		t.Fatal("older pack for the same runtime tree not quick-rebuilt")
	}
	if err := buildStartupPackFromDir(root); err != nil {
		t.Fatal(err)
	}
	if err := startupPackUsable(root); err != nil {
		t.Fatalf("rebuilt: %v", err)
	}
	nh, err := readStartupPackHeader(startupPackPath())
	if err != nil || nh.Builder != startupPackBuilder || nh.PlFiles == 0 {
		t.Fatalf("rebuilt header %+v %v", nh, err)
	}
}

func TestStartupPackRefusesOtherRuntimeVersion(t *testing.T) {
	root := t.TempDir()
	packTestTree(t, root)
	in := packTestInput(t, root, embeddedPluginsHash())
	in.rtVersion = "9.9.10"
	if _, err := buildStartupPack(in, &bytes.Buffer{}); err == nil {
		t.Fatal("built for another runtime version")
	}
}

func TestStartupPackFromZipMatchesDir(t *testing.T) {
	root := t.TempDir()
	packTestTree(t, root)
	var zb bytes.Buffer
	zw := zip.NewWriter(&zb)
	err := filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel, _ := filepath.Rel(root, p)
		w, err := zw.Create("dsh-runtime/" + filepath.ToSlash(rel))
		if err != nil {
			return err
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		_, err = w.Write(b)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	zr, err := zip.NewReader(bytes.NewReader(zb.Bytes()), int64(zb.Len()))
	if err != nil {
		t.Fatal(err)
	}
	fromDir := packTestInput(t, root, embeddedPluginsHash())
	fromZip := fromDir
	fromZip.rt = newZipPackSource(zr)
	_, a, ad := buildTestPack(t, fromDir)
	_, b, bd := buildTestPack(t, fromZip)
	aj, _ := json.Marshal(a)
	bj, _ := json.Marshal(b)
	if !bytes.Equal(aj, bj) || !bytes.Equal(ad, bd) {
		t.Fatalf("zip and directory builds differ:\n%s\n%s", aj, bj)
	}
}

// writeUsablePack builds the real pack file for root, as the client does, from
// a manifest made for the test tree.
func writeUsablePack(t *testing.T, root string) {
	t.Helper()
	in := packTestInput(t, root, embeddedPluginsHash())
	in.manifestID = startupManifestHash()
	in.rtVersion = readRuntimeVersion(root)
	if _, err := writeStartupPack(in, nil); err != nil {
		t.Fatal(err)
	}
}

func TestStartupPackUsableChecks(t *testing.T) {
	root := usePackDirs(t)
	packTestTree(t, root)
	writeUsablePack(t, root)
	if err := startupPackUsable(root); err != nil {
		t.Fatalf("fresh pack: %v", err)
	}

	// The same version unpacked again (an update, the kept copy swapped in).
	later := time.Now().Add(time.Minute)
	if err := os.Chtimes(filepath.Join(root, "VERSION"), later, later); err != nil {
		t.Fatal(err)
	}
	if err := startupPackUsable(root); err == nil {
		t.Fatal("pack for another unpack of the runtime accepted")
	}
	writeUsablePack(t, root)

	// Cut short.
	b, err := os.ReadFile(startupPackPath())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(startupPackPath(), b[:len(b)-10], 0o644); err != nil {
		t.Fatal(err)
	}
	if err := startupPackUsable(root); err == nil {
		t.Fatal("truncated pack accepted")
	}
	// Not a pack at all.
	if err := os.WriteFile(startupPackPath(), []byte("garbage"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := startupPackUsable(root); err == nil {
		t.Fatal("garbage accepted")
	}

	// Marked bad: neither used nor rebuilt the same.
	writeUsablePack(t, root)
	markStartupPackBad(wantStartupPackIdentity(root))
	if err := startupPackUsable(root); err != errStartupPackBad {
		t.Fatalf("bad pack: %v", err)
	}
	if err := buildStartupPackFromDir(root); err != errStartupPackBad {
		t.Fatalf("rebuild of a bad pack: %v", err)
	}
}

func TestWithStartupPackArgv(t *testing.T) {
	root := usePackDirs(t)
	packTestTree(t, root)
	if err := writeStartupHook(); err != nil {
		t.Fatal(err)
	}
	if err := writePlugins(); err != nil {
		t.Fatal(err)
	}
	argv := runtimeNodeCommand(root)
	src := resolvedDSH{Kind: sourceCache, Path: root}

	// No pack: unchanged.
	got, env, id := withStartupPack(context.Background(), argv, src)
	if strings.Join(got, "\x00") != strings.Join(argv, "\x00") || env != nil || id != "" {
		t.Fatalf("without a pack: %v %v %q", got, env, id)
	}
	// Wait out the background build it started (the test manifest is not the
	// embedded one, so it fails), then write a usable one.
	for startupPackBuilding.Load() {
		time.Sleep(10 * time.Millisecond)
	}
	writeUsablePack(t, root)

	got, env, id = withStartupPack(context.Background(), argv, src)
	if len(got) != len(argv)+2 || got[0] != argv[0] || got[1] != "--import" || got[3] != argv[1] {
		t.Fatalf("argv = %v", got)
	}
	if !strings.HasPrefix(got[2], "file:///") || !strings.Contains(got[2], "%E7%94%A8%E6%88%B7%20%E5%90%8D") {
		t.Fatalf("hook URL = %s", got[2])
	}
	if id != wantStartupPackIdentity(root) {
		t.Fatalf("identity = %q", id)
	}
	want := map[string]string{"QIAO_STARTUP_PACK": startupPackPath(), "QIAO_STARTUP_RT": root, "QIAO_STARTUP_PL": pluginsDir()}
	for _, e := range env {
		k, v, _ := strings.Cut(e, "=")
		if k == "NODE_OPTIONS" {
			t.Fatal("NODE_OPTIONS set")
		}
		if want[k] != v {
			t.Fatalf("%s=%s, want %s", k, v, want[k])
		}
		delete(want, k)
	}
	if len(want) != 0 {
		t.Fatalf("missing %v", want)
	}

	// Not Qiao's runtime: unchanged.
	if got, _, _ := withStartupPack(context.Background(), argv, resolvedDSH{Kind: sourcePath, Path: root}); len(got) != len(argv) {
		t.Fatalf("PATH dsh got the hook: %v", got)
	}
	// A plugins directory from another build: unchanged.
	stamp := filepath.Join(pluginsDir(), pluginsStampName)
	writeTestFile(t, stamp, "other\n")
	if got, _, _ := withStartupPack(context.Background(), argv, src); len(got) != len(argv) {
		t.Fatalf("pack used with another build's plugins: %v", got)
	}
	writeTestFile(t, stamp, embeddedPluginsHash()+"\n")
	// A hook on disk from another build: unchanged.
	writeTestFile(t, startupHookPath(), "// old\n")
	if got, _, _ := withStartupPack(context.Background(), argv, src); len(got) != len(argv) {
		t.Fatalf("stale hook used: %v", got)
	}
}

func TestFileURLOf(t *testing.T) {
	if got := fileURLOf("/tmp/a b/中文/#1%/h.mjs"); got != "file:///tmp/a%20b/%E4%B8%AD%E6%96%87/%231%25/h.mjs" {
		t.Fatalf("got %s", got)
	}
	if runtime.GOOS == "windows" {
		if got := fileURLOf(`C:\Users\张 三\AppData\h.mjs`); got != "file:///C:/Users/%E5%BC%A0%20%E4%B8%89/AppData/h.mjs" {
			t.Fatalf("got %s", got)
		}
	}
}

func TestPackPathHelpers(t *testing.T) {
	for spec, want := range map[string]string{"zod": "zod", "zod/v4": "zod", "@a/b/c": "@a/b", "./x": "", "#x": "", "node:fs": "", "/abs": "", "@a": ""} {
		if got := bareName(spec); got != want {
			t.Errorf("bareName(%q) = %q, want %q", spec, got, want)
		}
	}
	if r, ok := packageRootOf("rt:node_modules/@s/p/node_modules/zod/lib/x.js"); !ok || r != "rt:node_modules/@s/p/node_modules/zod" {
		t.Errorf("packageRootOf = %q", r)
	}
	if _, rel, ok := splitPackPath("rt:a/b%20c/%E4%B8%AD.js"); !ok || rel != "a/b c/中.js" {
		t.Errorf("splitPackPath = %q %v", rel, ok)
	}
	for _, bad := range []string{"xx:a.js", "rt:../a.js", "rt:a/../../b.js", "rt:/etc/passwd", "rt:%zz"} {
		if _, _, ok := splitPackPath(bad); ok {
			t.Errorf("splitPackPath(%q) accepted", bad)
		}
	}
}

func TestWritePluginsSkipsWhenUnchanged(t *testing.T) {
	usePackDirs(t)
	if err := writePlugins(); err != nil {
		t.Fatal(err)
	}
	extra := filepath.Join(pluginsDir(), "kept.txt")
	writeTestFile(t, extra, "")
	if err := writePlugins(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(extra); err != nil {
		t.Fatal("an unchanged plugins directory was rewritten")
	}
	// A file gone or cut short behind a matching stamp: rewritten.
	kb := filepath.Join(pluginsDir(), "dsh-qiao-skills", "index.js")
	for _, damage := range []func() error{
		func() error { return os.Remove(kb) },
		func() error { return os.Truncate(kb, 1) },
	} {
		if err := damage(); err != nil {
			t.Fatal(err)
		}
		if pluginsDirCurrent() {
			t.Fatal("a damaged plugins directory passes as current")
		}
		if err := writePlugins(); err != nil {
			t.Fatal(err)
		}
		want, _ := plugins.ReadFile("plugins/dsh-qiao-skills/index.js")
		if got, err := os.ReadFile(kb); err != nil || !bytes.Equal(got, want) {
			t.Fatalf("plugin file not repaired: %v", err)
		}
		writeTestFile(t, extra, "")
	}
	writeTestFile(t, filepath.Join(pluginsDir(), pluginsStampName), "other\n")
	if err := writePlugins(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(extra); err == nil {
		t.Fatal("a directory from another build was not replaced")
	}
	b, err := os.ReadFile(filepath.Join(pluginsDir(), pluginsStampName))
	if err != nil || strings.TrimSpace(string(b)) != embeddedPluginsHash() {
		t.Fatalf("stamp = %q, %v", b, err)
	}
}

func TestLaunchEnvHasNoPlatformKeys(t *testing.T) {
	t.Setenv("KB_BASE_URL", "https://platform.invalid")
	t.Setenv("KB_API_KEY", "left-over")
	for _, e := range launchEnv(t.TempDir(), resolvedDSH{Kind: sourceManual}) {
		if strings.HasPrefix(e, "KB_BASE_URL=") || strings.HasPrefix(e, "KB_API_KEY=") {
			t.Fatalf("dsh would get %s", strings.SplitN(e, "=", 2)[0])
		}
	}
}

func TestLaunchEnvDropsNodeOptions(t *testing.T) {
	t.Setenv("NODE_OPTIONS", "--require /gone.js")
	t.Setenv("NODE_EXTRA_CA_CERTS", "/ca.pem")
	env := launchEnv("/tmp/dsh-home", resolvedDSH{Kind: sourceManual})
	ca := false
	for _, e := range env {
		if strings.HasPrefix(strings.ToUpper(e), "NODE_OPTIONS=") {
			t.Fatalf("passed on: %s", e)
		}
		ca = ca || e == "NODE_EXTRA_CA_CERTS=/ca.pem"
	}
	if !ca {
		t.Fatal("NODE_EXTRA_CA_CERTS dropped")
	}
}

func TestLaunchEnvDropsSSHSession(t *testing.T) {
	t.Setenv("SSH_CONNECTION", "10.0.0.2 50000 10.0.0.1 22")
	t.Setenv("SSH_CLIENT", "10.0.0.2 50000 22")
	t.Setenv("SSH_TTY", "/dev/ttys001")
	t.Setenv("SSH_AUTH_SOCK", "/tmp/agent.sock")
	env := launchEnv("/tmp/dsh-home", resolvedDSH{Kind: sourceManual})
	agent := false
	for _, e := range env {
		k, _, _ := strings.Cut(e, "=")
		if k == "SSH_CONNECTION" || k == "SSH_CLIENT" || k == "SSH_TTY" {
			t.Fatalf("passed on: %s", e)
		}
		agent = agent || e == "SSH_AUTH_SOCK=/tmp/agent.sock"
	}
	if !agent {
		t.Fatal("SSH_AUTH_SOCK dropped")
	}
}

func TestNotePackOutcome(t *testing.T) {
	root := usePackDirs(t)
	packTestTree(t, root)
	d := &DSH{}
	d.packUsed = "id-1"
	d.notePackOutcome(false, nil)
	if !d.packOff || d.packSuspect != "id-1" {
		t.Fatalf("after a failed start with the pack: off=%v suspect=%q", d.packOff, d.packSuspect)
	}
	// The next start, without it, fails too: not the pack's fault.
	d.packUsed = ""
	d.notePackOutcome(false, nil)
	if _, err := os.Stat(startupPackBadPath()); err == nil {
		t.Fatal("marked bad although dsh failed without it too")
	}
	// Then one comes up without it: it was the pack.
	d.notePackOutcome(true, nil)
	if !startupPackMarkedBad("id-1") {
		t.Fatal("not marked bad")
	}
}

// TestStartupHookServesPack runs the hook in a real node on a small runtime:
// modules come from the pack, a corrupt pack falls back to disk, and dsh's
// own node children do not pick the hook up. QIAO_TEST_NODE names the node
// (>= 22.15); without one on PATH the test is skipped.
func TestStartupHookServesPack(t *testing.T) {
	node := os.Getenv("QIAO_TEST_NODE")
	if node == "" {
		node, _ = exec.LookPath("node")
	}
	if node == "" {
		t.Skip("no node; set QIAO_TEST_NODE")
	}
	root := usePackDirs(t)
	packTestTree(t, root)
	bin := dshBinJS(root)
	writeTestFile(t, bin, `import { v } from "./dep.js";
import { fork } from "node:child_process";
import { createRequire } from "node:module";
console.log("value " + v + " " + createRequire(import.meta.url)("a"));
const child = fork(new URL("./child.js", import.meta.url), [], { stdio: "inherit" });
child.on("exit", () => {});
`)
	writeTestFile(t, filepath.Join(filepath.Dir(bin), "child.js"), `console.log("child pack=" + (process.env.QIAO_STARTUP_PACK ?? "none") + " import=" + process.execArgv.includes("--import"));
`)
	if err := writeStartupHook(); err != nil {
		t.Fatal(err)
	}
	if err := writePlugins(); err != nil {
		t.Fatal(err)
	}
	writeUsablePack(t, root)
	// What is on disk now differs from the pack: which one node ran shows.
	writeTestFile(t, filepath.Join(filepath.Dir(bin), "dep.js"), "export const v = 2\n")
	writeTestFile(t, filepath.Join(root, "node_modules/a/node_modules/z/index.js"), "module.exports = 'Z'\n")

	run := func() string {
		t.Helper()
		argv, env, _ := withStartupPack(context.Background(), []string{node, bin}, resolvedDSH{Kind: sourceCache, Path: root})
		cmd := exec.Command(argv[0], argv[1:]...)
		cmd.Env = append(withoutNodeOptions(os.Environ()), env...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("%v: %s", err, out)
		}
		return string(out)
	}
	// withStartupPack compares the pack with the runtime: bin.js and dep.js
	// were rewritten, but VERSION and package.json (the stamp) were not.
	out := run()
	if !strings.Contains(out, "value 1 z") || !strings.Contains(out, "qiao-startup-pack: loads 4/4 hit, resolves 2/5 hit") {
		t.Fatalf("with the pack:\n%s", out)
	}
	if !strings.Contains(out, "child pack=none import=true") || strings.Count(out, "qiao-startup-pack:") != 1 {
		t.Fatalf("the child picked the hook up:\n%s", out)
	}

	// One byte off in the body: the hook turns itself off, node reads disk.
	b, err := os.ReadFile(startupPackPath())
	if err != nil {
		t.Fatal(err)
	}
	b[len(b)-3] ^= 0x20
	if err := os.WriteFile(startupPackPath(), b, 0o644); err != nil {
		t.Fatal(err)
	}
	out = run()
	if !strings.Contains(out, "value 2 Z") || !strings.Contains(out, "qiao-startup-pack: off: pack checksum mismatch") {
		t.Fatalf("corrupt pack:\n%s", out)
	}
}

// TestStartupManifestCurrent is the release gate (release.sh,
// verify-release.sh; QIAO_STARTUP_MANIFEST_CHECK=1): the embedded manifest
// must be recorded for dsh.version and for exactly the embedded plugins. Not
// by default: after a plugin change in development the manifest is merely
// stale (the client then leaves the plugins out of the pack), and recording
// needs the Mac runtime.
func TestStartupManifestCurrent(t *testing.T) {
	if os.Getenv("QIAO_STARTUP_MANIFEST_CHECK") != "1" {
		t.Skip("release check; set QIAO_STARTUP_MANIFEST_CHECK=1")
	}
	m, err := parseStartupManifest(startupManifestJSON)
	if err != nil {
		t.Fatal(err)
	}
	pin, err := os.ReadFile(filepath.Join("..", "..", "dsh.version"))
	if err != nil {
		t.Fatal(err)
	}
	const how = `re-record on the Mac: "vendor/dsh/node" scripts/startup-pack/record.mjs, then commit internal/app/startup-manifest.json`
	if want := strings.TrimSpace(string(pin)); m.DSHVersion != want {
		t.Fatalf("startup-manifest.json is for dsh %s, dsh.version is %s; %s", m.DSHVersion, want, how)
	}
	if m.PluginsHash != embeddedPluginsHash() {
		t.Fatalf("startup-manifest.json was recorded for other plugins than internal/app/plugins; %s", how)
	}
}

// A header whose lengths do not fit the file (it is outside the body CRC) is
// refused before anything slices with it, and a rebuild over such a pack
// neither panics nor fails (review 2026-11-30: "slice bounds out of range").
func TestStartupPackHeaderLengthsChecked(t *testing.T) {
	root := usePackDirs(t)
	packTestTree(t, root)
	writeUsablePack(t, root)
	good, err := os.ReadFile(startupPackPath())
	if err != nil {
		t.Fatal(err)
	}
	h, err := readStartupPackHeader(startupPackPath())
	if err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"99999999", "-1"} {
		old := fmt.Sprintf(`"indexLen":%d`, h.IndexLen)
		forged := strings.Replace(string(good), old, `"indexLen":`+bad, 1)
		// Keep the file size consistent with the header: only indexLen lies.
		forgedHeader := len(forged) - len(good)
		b := []byte(forged)
		hl := uint32(int(binaryHeaderLen(good)) + forgedHeader)
		b[12], b[13], b[14], b[15] = byte(hl), byte(hl>>8), byte(hl>>16), byte(hl>>24)
		if err := os.WriteFile(startupPackPath(), b, 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := readStartupPackHeader(startupPackPath()); err == nil {
			t.Fatalf("indexLen %s accepted", bad)
		}
		if _, _, _, err := readStartupPack(startupPackPath()); err == nil {
			t.Fatalf("indexLen %s: whole pack accepted", bad)
		}
		// The rebuild path that used to panic.
		func() {
			defer func() {
				if r := recover(); r != nil {
					t.Fatalf("rebuild over indexLen %s panicked: %v", bad, r)
				}
			}()
			_ = buildStartupPackFromDir(root)
		}()
	}
}

func binaryHeaderLen(pack []byte) uint32 {
	return uint32(pack[12]) | uint32(pack[13])<<8 | uint32(pack[14])<<16 | uint32(pack[15])<<24
}

// useTestManifest makes the embedded manifest one written for packTestTree
// (pluginsHash only tells two of them apart), for this test.
func useTestManifest(t *testing.T, plHash string) {
	t.Helper()
	b, err := json.Marshal(packTestManifest(t, plHash))
	if err != nil {
		t.Fatal(err)
	}
	old := startupManifestJSON
	startupManifestJSON = b
	t.Cleanup(func() { startupManifestJSON = old })
}

// waitPackBuild waits out a background build.
func waitPackBuild(t *testing.T) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for startupPackBuilding.Load() {
		if time.Now().After(deadline) {
			t.Fatal("background build did not finish")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestDecideStartupPack(t *testing.T) {
	other := fmt.Errorf("built for another runtime, plugins or manifest")
	for _, c := range []struct {
		usable error
		quick  bool
		want   startupPackDecision
	}{
		{errStartupPackBad, true, packSkip},
		{fmt.Errorf("wrapped: %w", errStartupPackBad), false, packSkip},
		{other, true, packBuildFirst},
		{other, false, packBuildLater},
		{os.ErrNotExist, false, packBuildLater},
	} {
		if got := decideStartupPack(c.usable, c.quick); got != c.want {
			t.Errorf("decide(%v, %v) = %v, want %v", c.usable, c.quick, got, c.want)
		}
	}
}

func TestStartupPackQuickRebuild(t *testing.T) {
	root := usePackDirs(t)
	packTestTree(t, root)
	useTestManifest(t, "a")
	if startupPackQuickRebuild(root) {
		t.Fatal("no pack on disk: quick")
	}
	writeUsablePack(t, root)
	// A client update: another manifest (or plugins), the same runtime tree.
	useTestManifest(t, "b")
	if err := startupPackUsable(root); err == nil {
		t.Fatal("pack for the old manifest usable")
	}
	if !startupPackQuickRebuild(root) {
		t.Fatal("only the manifest changed: not quick")
	}
	// That same new pack marked bad before: nothing to wait for.
	markStartupPackBad(wantStartupPackIdentity(root))
	if startupPackQuickRebuild(root) {
		t.Fatal("bad identity: quick")
	}
	if err := os.Remove(startupPackBadPath()); err != nil {
		t.Fatal(err)
	}
	// The runtime unpacked again: a full rebuild, not quick.
	later := time.Now().Add(time.Minute)
	if err := os.Chtimes(filepath.Join(root, "VERSION"), later, later); err != nil {
		t.Fatal(err)
	}
	if startupPackQuickRebuild(root) {
		t.Fatal("another runtime tree: quick")
	}
}

// After a client update only the plugins or the manifest changed: the pack is
// rebuilt (for real, reusing its runtime part) before dsh starts, which then
// starts with it.
func TestWithStartupPackRebuildsBeforeStart(t *testing.T) {
	root := usePackDirs(t)
	packTestTree(t, root)
	if err := writeStartupHook(); err != nil {
		t.Fatal(err)
	}
	if err := writePlugins(); err != nil {
		t.Fatal(err)
	}
	useTestManifest(t, "a")
	writeUsablePack(t, root)
	useTestManifest(t, "b")
	argv := runtimeNodeCommand(root)
	src := resolvedDSH{Kind: sourceCache, Path: root}
	got, env, id := withStartupPack(context.Background(), argv, src)
	if len(got) != len(argv)+2 || got[1] != "--import" || len(env) != 3 || id != wantStartupPackIdentity(root) {
		t.Fatalf("not started with the rebuilt pack: %v %v %q", got, env, id)
	}
	if err := startupPackUsable(root); err != nil {
		t.Fatalf("rebuilt pack: %v", err)
	}
	if startupPackBuilding.Load() {
		t.Fatal("build flag left set")
	}
}

func TestWithStartupPackRebuildFallbacks(t *testing.T) {
	root := usePackDirs(t)
	packTestTree(t, root)
	if err := writeStartupHook(); err != nil {
		t.Fatal(err)
	}
	if err := writePlugins(); err != nil {
		t.Fatal(err)
	}
	useTestManifest(t, "a")
	writeUsablePack(t, root)
	useTestManifest(t, "b")
	argv := runtimeNodeCommand(root)
	src := resolvedDSH{Kind: sourceCache, Path: root}
	plain := func(got []string, env []string, id string) bool {
		return strings.Join(got, "\x00") == strings.Join(argv, "\x00") && env == nil && id == ""
	}
	oldFn, oldCap := buildStartupPackFn, startupPackWaitCap
	t.Cleanup(func() { buildStartupPackFn, startupPackWaitCap = oldFn, oldCap })

	// The build fails: start without the pack.
	buildStartupPackFn = func(string) error { return fmt.Errorf("disk full") }
	if got, env, id := withStartupPack(context.Background(), argv, src); !plain(got, env, id) {
		t.Fatalf("failed rebuild: %v %v %q", got, env, id)
	}
	waitPackBuild(t)

	// The build panics: start without, and Qiao is still here.
	buildStartupPackFn = func(string) error { panic("bad pack") }
	if got, env, id := withStartupPack(context.Background(), argv, src); !plain(got, env, id) {
		t.Fatalf("panicking rebuild: %v %v %q", got, env, id)
	}
	waitPackBuild(t)

	// Past the cap: start without; the build goes on and finishes later.
	startupPackWaitCap = 20 * time.Millisecond
	release := make(chan struct{})
	finished := make(chan struct{})
	buildStartupPackFn = func(r string) error {
		defer close(finished)
		<-release
		return buildStartupPackFromDir(r)
	}
	began := time.Now()
	if got, env, id := withStartupPack(context.Background(), argv, src); !plain(got, env, id) {
		t.Fatalf("slow rebuild: %v %v %q", got, env, id)
	}
	if d := time.Since(began); d > 2*time.Second {
		t.Fatalf("waited %s past a 20ms cap", d)
	}
	// While it runs, a restart does not start a second build nor wait.
	if got, env, id := withStartupPack(context.Background(), argv, src); !plain(got, env, id) {
		t.Fatalf("during the build: %v %v %q", got, env, id)
	}
	close(release)
	<-finished
	waitPackBuild(t)
	if err := startupPackUsable(root); err != nil {
		t.Fatalf("background build after the cap: %v", err)
	}

	// Another runtime tree: no waiting, the full build goes to the background.
	later := time.Now().Add(time.Minute)
	if err := os.Chtimes(filepath.Join(root, "VERSION"), later, later); err != nil {
		t.Fatal(err)
	}
	called := make(chan struct{}, 1)
	block := make(chan struct{})
	buildStartupPackFn = func(string) error {
		called <- struct{}{}
		<-block
		return nil
	}
	startupPackWaitCap = time.Hour
	if got, env, id := withStartupPack(context.Background(), argv, src); !plain(got, env, id) {
		t.Fatalf("full rebuild: %v %v %q", got, env, id)
	}
	select {
	case <-called:
	case <-time.After(5 * time.Second):
		t.Fatal("no background build for another runtime tree")
	}
	close(block)
	waitPackBuild(t)
}

// A pack written before the welcome notice field was dropped (its header
// still carries "welcome") reads as before: the extra field is ignored.
func TestPackHeaderIgnoresOldWelcomeField(t *testing.T) {
	root := usePackDirs(t)
	packTestTree(t, root)
	in := packTestInput(t, root, embeddedPluginsHash())
	in.manifestID = startupManifestHash()
	in.rtVersion = readRuntimeVersion(root)
	if _, err := writeStartupPack(in, nil); err != nil {
		t.Fatal(err)
	}
	want, err := readStartupPackHeader(startupPackPath())
	if err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(startupPackPath())
	if err != nil {
		t.Fatal(err)
	}
	// Same layout as writeStartupPack: 16 fixed bytes (the last 4 the header
	// length), the JSON header, then the body.
	n := binary.LittleEndian.Uint32(b[12:16])
	head := bytes.Replace(b[16:16+n], []byte(`"dsh":`), []byte(`"welcome":"2026-12-01.1","dsh":`), 1)
	if len(head) == int(n) {
		t.Fatal("header has no \"dsh\" field to put the old one before")
	}
	old := append(append([]byte{}, b[:16]...), head...)
	binary.LittleEndian.PutUint32(old[12:16], uint32(len(head)))
	old = append(old, b[16+n:]...)
	if err := os.WriteFile(startupPackPath(), old, 0o644); err != nil {
		t.Fatal(err)
	}
	got, err := readStartupPackHeader(startupPackPath())
	if err != nil {
		t.Fatalf("old header: %v", err)
	}
	if got.DSH != want.DSH || got.Runtime != want.Runtime || got.Builder != want.Builder {
		t.Fatalf("old header read as %+v, want %+v", got, want)
	}
}

// Quitting while a start waits for the quick rebuild: the wait ends at once.
func TestRebuildBeforeStartHonoursContext(t *testing.T) {
	root := usePackDirs(t)
	packTestTree(t, root)
	oldFn, oldCap := buildStartupPackFn, startupPackWaitCap
	t.Cleanup(func() { buildStartupPackFn, startupPackWaitCap = oldFn, oldCap })
	startupPackWaitCap = time.Hour
	release := make(chan struct{})
	buildStartupPackFn = func(string) error { <-release; return nil }
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	done := make(chan bool, 1)
	go func() { done <- rebuildStartupPackBeforeStart(ctx, root) }()
	select {
	case ok := <-done:
		if ok {
			t.Fatal("cancelled wait reported a pack")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("wait ignored the context")
	}
	close(release)
	waitPackBuild(t)
}

func zipOfTree(t *testing.T, root string) *zip.Reader {
	t.Helper()
	var zb bytes.Buffer
	zw := zip.NewWriter(&zb)
	err := filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel, _ := filepath.Rel(root, p)
		w, err := zw.Create("dsh-runtime/" + filepath.ToSlash(rel))
		if err != nil {
			return err
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		_, err = w.Write(b)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	zr, err := zip.NewReader(bytes.NewReader(zb.Bytes()), int64(zb.Len()))
	if err != nil {
		t.Fatal(err)
	}
	return zr
}

// Plugins changed since the recording turned a commonjs module into an ES
// module: neither its file entry nor a resolve to it may be kept, or the
// resolve would hand node the old format for the file on disk.
func TestStartupPackLooseDropsResolveToReformattedPlugin(t *testing.T) {
	root := t.TempDir()
	packTestTree(t, root)
	in := packTestInput(t, root, "recorded-for-other-plugins")
	m := in.manifest
	m.Paths = append(m.Paths, "pl:dsh-qiao-skills/lib/manage.js")
	scope := float64(len(m.Paths) - 1)
	kb := float64(7) // pl:dsh-qiao-skills/index.js
	m.Files = append(m.Files, []any{scope, "commonjs"}) // the build has it as module
	m.Resolves = append(m.Resolves, []any{kb, "./lib/manage.js", float64(0), scope, "commonjs"})
	_, idx, _ := buildTestPack(t, in)
	if _, ok := idx.F["pl:dsh-qiao-skills/lib/manage.js"]; ok {
		t.Fatal("file packed with a format it no longer has")
	}
	if _, ok := idx.R["pl:dsh-qiao-skills/index.js\x00./lib/manage.js\x00"+m.Conds[0]]; ok {
		t.Fatal("resolve kept to a file entry that was dropped")
	}
	if _, ok := idx.F["pl:dsh-qiao-skills/index.js"]; !ok {
		t.Fatal("the unchanged module dropped too")
	}
}

// A bad mark from an older builder does not hold for a newer one's pack.
func TestStartupPackBadMarkCarriesBuilder(t *testing.T) {
	root := usePackDirs(t)
	packTestTree(t, root)
	id := wantStartupPackIdentity(root)
	writeTestFile(t, startupPackBadPath(), id+"\n") // as builder 1 wrote it
	if startupPackMarkedBad(id) {
		t.Fatal("mark from an older builder still holds")
	}
	markStartupPackBad(id)
	if !startupPackMarkedBad(id) {
		t.Fatal("this builder's mark does not hold")
	}
}

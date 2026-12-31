package app

import (
	"archive/zip"
	"context"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// bskFiles is the tree checkBSK accepts for version, as publish-bsk.sh packs it.
func bskFiles(version string) map[string]string {
	return map[string]string{
		"VERSION":                        version + "\n",
		filepath.Base(bskBinary("root")): "",
		"LICENSE":                        "MIT",
	}
}

func writeBSKTree(t *testing.T, root, version string) {
	t.Helper()
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	for name, body := range bskFiles(version) {
		if err := os.WriteFile(filepath.Join(root, name), []byte(body), 0o755); err != nil {
			t.Fatal(err)
		}
	}
}

func writeBSKZip(t *testing.T, zipPath, version string) {
	t.Helper()
	f, err := os.Create(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	w := zip.NewWriter(f)
	for name, body := range bskFiles(version) {
		hdr := &zip.FileHeader{Name: name, Method: zip.Deflate}
		hdr.SetMode(0o755)
		fw, err := w.CreateHeader(hdr)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(fw, body); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestCheckBSK(t *testing.T) {
	root := t.TempDir()
	if err := checkBSK(root); err == nil {
		t.Fatal("empty dir accepted")
	}
	writeBSKTree(t, root, "0.0.1")
	if err := checkBSK(root); err == nil || !strings.Contains(err.Error(), "not the pinned") {
		t.Fatalf("stale version: %v", err)
	}
	writeBSKTree(t, root, bskVersion)
	if err := checkBSK(root); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(bskBinary(root)); err != nil {
		t.Fatal(err)
	}
	if err := checkBSK(root); err == nil {
		t.Fatal("missing binary accepted")
	}
}

func TestEnsureBSKInstallsWithProgress(t *testing.T) {
	stage := t.TempDir()
	dest := filepath.Join(t.TempDir(), "bsk")
	writeBSKZip(t, filepath.Join(stage, bskAssetName()), bskVersion)
	t.Setenv("QIAO_BSK_BASE_URL", fileURL(stage))
	t.Setenv("QIAO_BSK_DIR", dest)

	var mu sync.Mutex
	var messages []string
	onPrep := func(p PrepProgress) {
		mu.Lock()
		defer mu.Unlock()
		messages = append(messages, p.Message)
	}
	if err := ensureBSK(context.Background(), onPrep); err != nil {
		t.Fatal(err)
	}
	if err := checkBSK(dest); err != nil {
		t.Fatal(err)
	}
	// 下载时说「正在下载」，解压换上时说「正在安装」，不混用。
	if len(messages) == 0 || slices.ContainsFunc(messages, func(m string) bool { return m != currentUI().DownloadingBrowser && m != currentUI().InstallingBrowser }) ||
		!slices.Contains(messages, currentUI().DownloadingBrowser) || !slices.Contains(messages, currentUI().InstallingBrowser) {
		t.Fatalf("progress messages = %q", messages)
	}

	// Installed and current: nothing to download, even with the source gone.
	t.Setenv("QIAO_BSK_BASE_URL", fileURL(filepath.Join(stage, "missing")))
	if err := ensureBSK(context.Background(), nil); err != nil {
		t.Fatal(err)
	}
}

func TestEnsureBSKSkipsDevBuild(t *testing.T) {
	dest := filepath.Join(t.TempDir(), "bsk")
	t.Setenv("QIAO_BSK_DIR", dest)
	t.Setenv("QIAO_BSK_BASE_URL", "")
	old := RuntimeBaseURL
	t.Cleanup(func() { RuntimeBaseURL = old })
	RuntimeBaseURL = ""
	if err := ensureBSK(context.Background(), nil); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(dest); !os.IsNotExist(err) {
		t.Fatalf("bsk dir created: %v", err)
	}
}

func TestFetchBSKInBackground(t *testing.T) {
	stage := t.TempDir()
	dest := filepath.Join(t.TempDir(), "bsk")
	writeBSKZip(t, filepath.Join(stage, bskAssetName()), bskVersion)
	t.Setenv("QIAO_BSK_BASE_URL", fileURL(stage))
	t.Setenv("QIAO_BSK_DIR", dest)

	isolateShellPrefs(t)
	storeShellPref(externalBrowserPref, "on")
	fetchBSKInBackground(context.Background())
	// A second call while the first install runs starts nothing.
	fetchBSKInBackground(context.Background())
	deadline := time.Now().Add(10 * time.Second)
	done := func() bool {
		st := readExternalBrowserStatus()
		return !bskFetching.Load() && checkBSK(dest) == nil && st.Installed && !st.Fetching
	}
	for !done() {
		if time.Now().After(deadline) {
			t.Fatalf("bsk not installed: %v", checkBSK(dest))
		}
		time.Sleep(10 * time.Millisecond)
	}
	if st := readExternalBrowserStatus(); !st.On || st.Error != "" {
		t.Fatalf("status after the install = %+v", st)
	}
}

func TestBSKBase(t *testing.T) {
	old := RuntimeBaseURL
	t.Cleanup(func() { RuntimeBaseURL = old })
	t.Setenv("QIAO_BSK_BASE_URL", "")
	RuntimeBaseURL = "https://github.com/example/qiao-runtime/releases/download/"
	if got, want := bskBase(), "https://github.com/example/qiao-runtime/releases/download/bsk-v"+bskVersion; got != want {
		t.Fatalf("bskBase = %q, want %q", got, want)
	}
	t.Setenv("QIAO_BSK_BASE_URL", "https://dev.example/bsk/")
	if got := bskBase(); got != "https://dev.example/bsk" {
		t.Fatalf("bskBase = %q", got)
	}
}

func TestBSKEnv(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "bsk")
	t.Setenv("QIAO_BSK_DIR", dir)
	t.Setenv("QIAO_BSK_BASE_URL", "")
	old := RuntimeBaseURL
	t.Cleanup(func() { RuntimeBaseURL = old })
	RuntimeBaseURL = ""
	isolateShellPrefs(t)
	storeShellPref(externalBrowserPref, "on")
	if env := bskEnv(); env != nil {
		t.Fatalf("env without the CLI in a dev build: %q", env)
	}

	// A release build names the CLI while it is still downloading.
	bin := "QIAO_BSK_PATH=" + bskBinary(dir)
	t.Setenv("QIAO_BSK_BASE_URL", "https://dev.example/bsk")
	if env := bskEnv(); !slices.Equal(env, []string{bin}) {
		t.Fatalf("env while downloading = %q", env)
	}
	t.Setenv("QIAO_BSK_BASE_URL", "")

	// An older CLI still runs while the pinned one downloads.
	writeBSKTree(t, dir, "0.0.1")
	if env := bskEnv(); !slices.Equal(env, []string{bin}) {
		t.Fatalf("env with an older CLI = %q", env)
	}

	writeBSKTree(t, dir, bskVersion)
	if env := bskEnv(); !slices.Equal(env, []string{bin}) {
		t.Fatalf("env = %q", env)
	}

	// Off: no row, even with the CLI on disk.
	storeShellPref(externalBrowserPref, "off")
	if env := bskEnv(); env != nil {
		t.Fatalf("env with the external browser off = %q", env)
	}
}

// QIAO_DSH_PACKAGE is for every plugin loaded by absolute path, so it does not
// depend on the external browser.
func TestDSHPackageEnv(t *testing.T) {
	rt := t.TempDir()
	src := resolvedDSH{Kind: sourceCache, Path: rt}
	// A runtime without the dsh package names no anchor; the plugins fall
	// back to dsh's entry script.
	if env := dshPackageEnv(src); env != nil {
		t.Fatalf("env = %q", env)
	}
	pkg := filepath.Join(rt, "node_modules", "@deepseek-ai", "dsh", "package.json")
	if err := os.MkdirAll(filepath.Dir(pkg), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(pkg, []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	isolateShellPrefs(t)
	storeShellPref(externalBrowserPref, "off")
	if env := dshPackageEnv(src); !slices.Equal(env, []string{"QIAO_DSH_PACKAGE=" + pkg}) {
		t.Fatalf("env with the runtime = %q", env)
	}
	if env := dshPackageEnv(resolvedDSH{Kind: sourceRepo, Path: rt}); env != nil {
		t.Fatalf("env for a repo dsh = %q", env)
	}
}

// The vendored plugin must load without a node_modules tree around it: every
// dsh import goes through qiao-dsh.mjs (scripts/browser-skill/patch.py). Since
// 0.6 it is a skill plus `bsk` in the shell, loaded through qiao-entry.mjs.
func TestBrowserSkillPluginIsPatched(t *testing.T) {
	files := map[string]string{}
	for _, name := range []string{"lib/index.mjs", "lib/skill.mjs", "lib/skill-content.generated.mjs", "qiao-entry.mjs", "qiao-dsh.mjs", "qiao-browser.mjs", "package.json"} {
		b, err := plugins.ReadFile("plugins/browser-skill/" + name)
		if err != nil {
			t.Fatal(err)
		}
		files[name] = string(b)
	}
	for _, name := range []string{"lib/index.mjs", "lib/skill.mjs", "qiao-entry.mjs"} {
		for _, line := range strings.Split(files[name], "\n") {
			if strings.HasPrefix(line, "import ") && strings.Contains(line, "@deepseek-ai/") {
				t.Errorf("%s: unpatched dsh import: %s", name, line)
			}
		}
	}
	if !strings.Contains(files["lib/index.mjs"], `import { dshImport } from "../qiao-dsh.mjs";`) {
		t.Error("index.mjs does not load dsh through qiao-dsh.mjs")
	}
	if !strings.Contains(files["lib/skill-content.generated.mjs"], "Qiao's sidebar browser (browser_tab_*) is the default") {
		t.Error("the skill keeps the upstream description")
	}
	if !strings.Contains(files["lib/skill.mjs"], "## In Qiao") {
		t.Error("the skill does not say how Qiao runs bsk")
	}
	if !strings.Contains(files["qiao-entry.mjs"], "ensureBrowser") || !strings.Contains(files["qiao-entry.mjs"], "ensureManagedDaemon") {
		t.Error("qiao-entry.mjs does not start the browser before `bsk open` or run the daemon")
	}
	if !strings.Contains(files["package.json"], `"version": "`+bskVersion+`"`) {
		t.Errorf("vendored plugin is not version %s; run scripts/sync-browser-skill.sh", bskVersion)
	}
	if _, err := plugins.ReadFile("plugins/browser-skill/lib/client.cjs"); err == nil {
		t.Error("a page half is back (lib/client.cjs): 0.6+ has none, and the patch row loads no client")
	}
	if !strings.Contains(string(launchPatch), "browser-skill/qiao-entry.mjs") {
		t.Error("patch does not load qiao-entry.mjs")
	}
	if !strings.Contains(string(launchPatch), "process.env.QIAO_BSK_PATH") {
		t.Error("patch does not read QIAO_BSK_PATH")
	}
	if !strings.Contains(string(launchPatch), "manageDaemon: false") {
		t.Error("patch lets upstream supervise the daemon too")
	}
}
